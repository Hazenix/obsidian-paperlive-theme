const { editorInfoField, editorLivePreviewField, finishRenderMath, loadMathJax, loadPrism, MarkdownRenderer, Plugin, renderMath } = require("obsidian");
const { EditorSelection, EditorState, findClusterBreak, MapMode, Prec, StateEffect, StateField } = require("@codemirror/state");
const { invertedEffects } = require("@codemirror/commands");
const { Decoration, EditorView, ViewPlugin, WidgetType } = require("@codemirror/view");

const quotedListMarker = Decoration.mark({ class: "typora-quote-list-marker" });
const quotedNumber = Decoration.mark({ class: "paperlive-quote-number" });
const listPadding = Decoration.mark({ class: "paperlive-list-padding" });
// 续行的缩进已由整行的内边距提供。收起对应源字符，避免留下第二个光标落点。
const hiddenPadding = Decoration.replace({});
const quotedListPattern = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+|$)/;
const nestedQuotePrefix = Decoration.mark({ class: "paperlive-quote-prefix" });
// Chromium 在两个行内节点的交界处可能把整段拼音追加到左侧透明的引用符里。
// 用零宽控件隔开输入位置，保留可编辑的 > 和空格，不向文档插入占位字符。
class QuoteInputBoundary extends WidgetType {
  toDOM(view) {
    const boundary = view.dom.ownerDocument.createElement("span");
    boundary.setAttribute("aria-hidden", "true");
    return boundary;
  }
}
const quoteInput = Decoration.widget({ widget: new QuoteInputBoundary(), side: -1 });
const quotedHeadingPattern = /^ {0,3}(#{1,6})[ \t]+/;
const nestedTableLinePattern = /^([ \t]*(?:>[ \t]*)+|[ \t]+)(\|.*\|)[ \t]*$/;
const tableSeparatorPattern = /^\|(?:[ \t]*:?-{3,}:?[ \t]*\|)+$/;

// 转义的竖线属于单元格内容。建表、改列和编辑单元格共用同一套边界。
function cellPipes(text) {
  const pipes = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\\") index++;
    else if (text[index] === "|") pipes.push(index);
  }
  return pipes;
}

function cellRange(doc, start, row, column) {
  const number = doc.lineAt(start).number + row + (row > 0 ? 1 : 0);
  if (number > doc.lines) return null;
  const line = doc.line(number);
  if (!nestedTableLinePattern.test(line.text)) return null;
  const pipes = cellPipes(line.text);
  if (column + 1 >= pipes.length) return null;
  const raw = line.text.slice(pipes[column] + 1, pipes[column + 1]);
  const from = line.from + pipes[column] + 1 + (raw.length - raw.trimStart().length);
  return { from, to: from + raw.trim().length, value: raw.trim() };
}

const nextCell = new WeakMap();
const tableNavigation = new WeakMap();

function columnAlignment(marker) {
  if (marker.startsWith(":")) return marker.endsWith(":") ? "center" : "left";
  return marker.endsWith(":") ? "right" : "";
}

function movedIndex(index, from, to) {
  if (index === from) return to;
  if (from < index && index <= to) return index - 1;
  if (to <= index && index < from) return index + 1;
  return index;
}

// DOM 的表头为第 0 行，Markdown 在表头之后另有一行对齐标记。
// 保留原始单元格、缩进和行尾空格。只在结构操作时读取整张表。
function tableChange(doc, first, last, draft, action) {
  const lines = [];
  for (let number = first; number <= last; number++) {
    const line = doc.line(number);
    const text = draft && draft.from >= line.from && draft.to <= line.to ?
      line.text.slice(0, draft.from - line.from) + draft.insert + line.text.slice(draft.to - line.from) : line.text;
    const pipes = cellPipes(text);
    if (pipes.length < 2) return null;
    lines.push({
      prefix: text.slice(0, pipes[0]), suffix: text.slice(pipes.at(-1) + 1),
      cells: pipes.slice(1).map((end, i) => text.slice(pipes[i] + 1, end)),
    });
  }
  const columns = lines[0].cells.length;
  const rows = lines.length - 1;
  if (action.type === "align") {
    const old = lines[1].cells[action.column];
    if (!old) return null;
    const alignment = columnAlignment(old.trim()) === action.align ? "" : action.align;
    lines[1].cells[action.column] = old.replace(/:?-{3,}:?/, marker => {
      const dashes = marker.replace(/:/g, "");
      return (alignment === "left" || alignment === "center" ? ":" : "") + dashes +
        (alignment === "right" || alignment === "center" ? ":" : "");
    });
  } else if (action.type === "move") {
    const { axis, from, to } = action;
    if (axis === "row") {
      if (Math.min(from, to) < 1 || Math.max(from, to) >= rows) return null;
      lines.splice(to + 1, 0, lines.splice(from + 1, 1)[0]);
    } else {
      // 同步移动分隔行中的冒号。缺列的表格不能用 DOM 自动补出的空格覆盖源码。
      if (Math.min(from, to) < 0 || Math.max(from, to) >= columns ||
          lines.some(line => line.cells.length !== columns)) return null;
      for (const { cells } of lines) cells.splice(to, 0, cells.splice(from, 1)[0]);
    }
  } else if (action.type === "remove") {
    if (action.row < 1 || action.row >= rows || rows <= 2) return null;
    lines.splice(action.row + 1, 1);
  } else if (action.type === "resize") {
    if (action.rows < 2 || action.columns < 1 || !Number.isSafeInteger(action.rows) ||
        !Number.isSafeInteger(action.columns) || action.rows * action.columns > 100000) return null;
    // 多出的单元格可能含有渲染器未显示的正文，不能按 DOM 的列数截掉它们。
    if (lines.some(line => line.cells.length > columns)) return null;
    lines.length = Math.min(lines.length, action.rows + 1);
    while (lines.length <= action.rows) lines.push({ prefix: lines[0].prefix, suffix: "", cells: [] });
    for (const [i, line] of lines.entries()) {
      line.cells.length = Math.min(line.cells.length, action.columns);
      while (line.cells.length < action.columns) line.cells.push(i === 1 ? " --- " : "   ");
    }
  } else return null;
  return {
    from: doc.line(first).from, to: doc.line(last).to,
    insert: lines.map(line => line.prefix + "|" + line.cells.join("|") + "|" + line.suffix).join("\n"),
  };
}

// WebKit 按各列的自然宽度等比压缩表格。Blink 则会预留每列的最小宽度，
// 导致中英文混排时短列过宽。仅设置占比，窄窗口下仍由浏览器保证最小内容宽度。
function sizeTableColumns(table) {
  const header = table.tHead?.rows[0];
  if (!header || header.cells.length < 2 || !table.isConnected ||
      table.querySelector("colgroup, [colspan], [rowspan], [width], .cm-editor, textarea, img")) return;
  const cells = [...header.cells];
  if (cells.some(cell => cell.style.width || cell.style.getPropertyValue("--paperlive-column-share"))) return;
  const original = table.getAttribute("style");
  let widths;
  try {
    table.style.setProperty("width", "max-content", "important");
    table.style.setProperty("max-width", "none", "important");
    widths = cells.map(cell => cell.getBoundingClientRect().width);
  } finally {
    if (original === null) table.removeAttribute("style");
    else table.setAttribute("style", original);
  }
  const sum = widths.reduce((total, width) => total + width, 0);
  if (!sum) return;
  cells.forEach((cell, column) => {
    cell.style.setProperty("--paperlive-column-share", widths[column] * 100 / sum + "%");
  });
}

// 表格属于列表时，行首可能是多个制表符。独立缩进的代码示例仍然按代码处理。
function indentColumns(text, columns = 0) {
  for (const char of text) {
    if (char === " ") columns++;
    else if (char === "\t") columns += 4 - columns % 4;
    else break;
  }
  return columns;
}

// 表格只有一行 Markdown。编辑时把换行标签还原为真实换行，行内代码和转义字符保持原样。
function cellText(source) {
  const breaks = [];
  const text = source.replace(/(`+).*?\1|\\.|<br\s*\/?>/gi, part => {
    if (part[0] !== "<") return part;
    breaks.push(part);
    return "\n";
  });
  return {
    text,
    markdown(value) {
      if (value === text) return source;
      let index = 0;
      return value.replace(/\\.|[|\n]/g, part => {
        if (part === "\n") return breaks[index++] ?? "<br>";
        return part === "|" ? "\\|" : part;
      });
    },
  };
}

// 点击单元格时尽量保留指针位置。公式等控件没有一一对应的源码位置，回退到末尾，避免误覆盖整格。
function pointerOffset(cell, event) {
  const doc = cell.ownerDocument;
  const point = doc.caretPositionFromPoint?.(event.clientX, event.clientY);
  const legacy = point ? null : doc.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = point?.offsetNode ?? legacy?.startContainer;
  if (!node || !cell.contains(node)) return null;
  const range = doc.createRange();
  range.selectNodeContents(cell);
  range.setEnd(node, point?.offset ?? legacy.startOffset);
  const before = range.cloneContents();
  for (const br of before.querySelectorAll("br")) br.replaceWith("\n");
  return { before: before.textContent, text: node.nodeType === 3 ? node.textContent : "", offset: point?.offset ?? legacy.startOffset };
}

// textarea 不提供光标所在的视觉行。只在有折行的格子里按上下键时测量，
// 让原生选区先走完格内的软折行和 <br>，到边缘再切换到相邻单元格。
function cellEdge(input, last) {
  const text = input.value;
  const doc = input.ownerDocument;
  const style = doc.defaultView.getComputedStyle(input);
  if (!input.clientWidth || input.scrollHeight <= parseFloat(style.lineHeight) + 1) {
    return last ? [text.lastIndexOf("\n") + 1, text.length] : [0, text.split("\n", 1)[0].length];
  }
  const mirror = doc.createElement("div");
  mirror.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding:0;border:0;white-space:pre-wrap";
  // clientWidth 会把窄列取整。哪怕少 0.4px，也可能把同一个英文词拆成两行。
  mirror.style.width = input.getBoundingClientRect().width + "px";
  for (const key of ["font", "lineHeight", "letterSpacing", "wordSpacing", "wordBreak", "overflowWrap", "tabSize"]) {
    mirror.style[key] = style[key];
  }
  mirror.textContent = text + "\u200b";
  doc.body.append(mirror);
  try {
    const range = doc.createRange();
    const top = offset => {
      range.setStart(mirror.firstChild, offset);
      range.setEnd(mirror.firstChild, offset + 1);
      return range.getBoundingClientRect().top;
    };
    const y = top(last ? text.length : 0);
    const tolerance = parseFloat(style.lineHeight) / 2;
    let low = 0, high = text.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (top(middle) < y + (last ? -tolerance : tolerance)) low = middle + 1;
      else high = middle;
    }
    // low 已经是下一视觉行的首字符，按 ↑ 时需要先回到首行。
    return last ? [low, text.length] : [0, Math.max(0, low - 1)];
  } finally {
    mirror.remove();
  }
}

// 只跨过插件实际收起的间距。连续空行和 Shift+Enter 产生的空行仍然可以停留。
function blockNeighbor(doc, number, step, spacing) {
  let adjacent = number + step;
  while (spacing.has(adjacent)) adjacent += step;
  if (adjacent < 1 || adjacent > doc.lines) return null;
  return doc.line(adjacent);
}

function selectVertical(view, position, assoc, goal) {
  const cursor = EditorSelection.cursor(position, assoc, undefined, goal);
  view.dispatch({ selection: EditorSelection.create([cursor]), scrollIntoView: true, userEvent: "select.keyboard" });
}

// 方向键有时命中折叠的井号、列表符或其后的空格。等编辑器按实际折行算出
// 目标行后再校正行首，保留目标列。左右键、鼠标和选区仍能进入 Markdown 标记。
function landOnText(transaction, field) {
  const { startState, selection } = transaction;
  if (!selection || transaction.docChanged || !transaction.isUserEvent("select") || transaction.isUserEvent("select.pointer") ||
      !startState.selection.main.empty || startState.selection.ranges.length !== 1 ||
      !selection.main.empty || selection.ranges.length !== 1) return transaction;
  const cursor = selection.main;
  const line = startState.doc.lineAt(cursor.head);
  const start = startState.field(field).index.textStarts[line.number - 1];
  if (!start || cursor.head >= start) return transaction;
  const corrected = EditorSelection.cursor(start, 1, cursor.bidiLevel, cursor.goalColumn);
  return [transaction, { selection: EditorSelection.create([corrected]) }];
}

function hitVisualRow(view, edge, step, goal) {
  const row = view.coordsAtPos(edge, step);
  if (!row || row.bottom <= row.top) return null;
  const x = view.contentDOM.getBoundingClientRect().left + goal;
  // 段首恰好是行内代码时，坐标查询会把光标送到反引号之后，来回一次
  // 就展开源码。目标列还在行首时直接保留原始偏移。
  if (step > 0 && x === row.left && view.state.sliceDoc(edge, edge + 1) === "`") {
    return { pos: edge, assoc: 1 };
  }
  const point = { x, y: (row.top + row.bottom) / 2 };
  // 折行处一个偏移对应两行。丢失 assoc 会使反向移动多跳一行。
  return view.posAndSideAtCoords?.(point) ?? { pos: view.posAtCoords(point), assoc: -step };
}

function moveToBlockLine(view, line, step, goal, entering, item) {
  const prefix = (entering?.prefix ?? quoteMarker).exec(line.text)?.[0].length ?? 0;
  const start = line.from + prefix + (item?.width ?? 0);
  const edge = step > 0 ? start : line.to;
  // 折叠时只有控件的位置。先展开，再按实际像素找首行或末行，不能按字符数猜中文或软折行的列。
  if (entering) selectVertical(view, edge, step, goal);
  const hit = hitVisualRow(view, edge, step, goal);
  const valid = hit?.pos != null && hit.pos >= line.from && hit.pos <= line.to;
  const anchor = valid ? Math.max(start, hit.pos) : edge;
  if (!entering || anchor !== edge) selectVertical(view, anchor, valid ? hit.assoc : step, goal);
  return true;
}

// 从第二视觉行向上时，命中点可能是编号后的空格。续行的原子范围还会把这个
// 落点推到上一段。仅纠正越过本行正文起点的移动，保留正常折行和左右键编辑。
function moveUpInsideItem(view, index, line, cursor) {
  const item = index.quotedItems.get(line.number);
  const prefix = item ? quoteMarker.exec(line.text)[0].length + item.width :
    index.quotedText[line.number - 1] || index.listRows.get(line.number)?.width;
  if (!prefix || cursor.head <= line.from + prefix) return false;
  const start = line.from + prefix;
  const first = view.coordsAtPos(start, 1);
  const caret = view.coordsAtPos(cursor.head, cursor.assoc || -1);
  if (!first || !caret || caret.top < first.bottom || view.moveVertically(cursor, false).head >= start) return false;
  const goal = cursor.goalColumn ?? caret.left - view.contentDOM.getBoundingClientRect().left;
  selectVertical(view, start, 1, goal);
  return true;
}

// 只跳过实时阅览中已经收起的普通围栏。嵌入式图表、折叠区域和其他插件
// 接管的代码块可能占用同一段 Markdown，但没有可供定位的原生代码行。
function nativeFence(view, index, line) {
  const side = index.codeEdges[line.number - 1];
  if (!side || line.from < view.viewport.from || line.to > view.viewport.to) return 0;
  const node = view.domAtPos(line.from).node;
  const row = (node.nodeType === 3 ? node.parentElement : node).closest(".cm-line");
  const marker = side === 1 ? "HyperMD-codeblock-begin" : "HyperMD-codeblock-end";
  return row?.classList.contains(marker) && !row.matches(".HyperMD-list-line, .HyperMD-quote") ? side : 0;
}

function moveAcrossBlock(view, index, down) {
  const { doc, selection } = view.state;
  if (!selection.main.empty || selection.ranges.length !== 1) return false;
  const line = doc.lineAt(selection.main.head);
  if (!down && moveUpInsideItem(view, index, line, selection.main)) return true;
  // 窄栏中，长网址可能把制表符或圆点单独挤到上一视觉行。若从正文开头
  // 再次命中该前缀，校正后会停在原处。直接从标记所在行向上寻找落点。
  if (!down && line.number > 1 && selection.main.head === index.textStarts[line.number - 1]) {
    const first = view.coordsAtPos(selection.main.head, 1);
    const marker = view.coordsAtPos(line.from, 1);
    if (first && marker && first.top >= marker.bottom && marker.bottom > marker.top) {
      const goal = selection.main.goalColumn ?? first.left - view.contentDOM.getBoundingClientRect().left;
      const above = view.moveVertically(EditorSelection.cursor(line.from, 1, undefined, goal), false);
      if (above.head < line.from) {
        selectVertical(view, above.head, above.assoc, goal);
        return true;
      }
    }
  }
  const step = down ? 1 : -1;
  const adjacent = blockNeighbor(doc, line.number, step, index.spacing);
  if (!adjacent) return false;
  const fence = index.fences.get(adjacent.number);
  const code = nativeFence(view, index, adjacent);
  // 段落与列表之间收起了空行。按键命中这段留白时，编辑器可能把列表缩进
  // 也算进目标列。只在跨这段间距时，用目标文字行的中心重新定位。
  const listBoundary = adjacent.number !== line.number + step && (
    (index.body[line.number - 1] && index.textStarts[adjacent.number - 1] && listItem.test(adjacent.text)) ||
    (index.body[adjacent.number - 1] && index.textStarts[line.number - 1] && listItem.test(line.text)));
  const continuation = index.listRows.get(adjacent.number)?.marker === null;
  if (!listBoundary && !continuation && !code && !fence && !index.quotedText[adjacent.number - 1] && !index.quotedItems.has(adjacent.number) &&
      !nestedTableLinePattern.test(adjacent.text)) return false;
  // 长段落和代码先走完当前行的软折行，才允许进入或离开块。
  const caret = view.coordsAtPos(selection.main.head, selection.main.assoc || step);
  const edge = view.coordsAtPos(down ? line.to : line.from, -step);
  if (!caret || !edge || caret.bottom <= edge.top || caret.top >= edge.bottom) return false;
  // 从内部离开时，下一块也可能是公式或表格。
  const leaving = code === -step || fence?.step === -step;
  const target = leaving ? blockNeighbor(doc, adjacent.number, step, index.spacing) : adjacent;
  if (!target) return false;
  const goal = selection.main.goalColumn ?? caret.left - view.contentDOM.getBoundingClientRect().left;
  const intoCode = (leaving ? nativeFence(view, index, target) : code) === step;
  if (listBoundary || intoCode || index.listRows.get(target.number)?.marker === null) {
    // 普通代码已经显示在编辑器里。直接定位到首行或末行，保留代码开头的空格和 >。
    const row = intoCode ? doc.line(target.number + step) : target;
    const start = index.textStarts[row.number - 1] || row.from;
    const hit = hitVisualRow(view, down ? start : row.to, step, goal);
    if (hit?.pos == null || hit.pos < row.from || hit.pos > row.to) return false;
    selectVertical(view, Math.max(start, hit.pos), hit.pos < start ? 1 : hit.assoc, goal);
    return true;
  }
  const entering = index.fences.get(target.number);
  if (entering) return moveToBlockLine(view, doc.line(target.number + step), step, goal, entering);
  if (!nestedTableLinePattern.test(target.text)) {
    // 行首的引用符和列表缩进不占正文宽度。向上走时若落入这段源码，
    // CodeMirror 会越过整个续行边界，把光标送到再上一行的末尾。
    return moveToBlockLine(view, target, step, goal, undefined, index.quotedItems.get(target.number));
  }
  for (const container of view.contentDOM.querySelectorAll(".typora-quote-table")) {
    const table = tableNavigation.get(container);
    if (!table || (down ? table.first : table.last) !== target.number) continue;
    return table.enter(down, caret.left);
  }
  return false;
}

// 在文档层浮动，避免撑高代码编辑器或被表格的横向滚动区裁切。
function tableTools(view, table, input, separator, row, column, apply) {
  const doc = input.ownerDocument;
  const win = doc.defaultView;
  const headers = [...table.rows[0].cells];
  const columns = headers.length;
  const rows = table.rows.length;
  const root = doc.createElement("div");
  root.className = "paperlive-table-tools";
  root.setAttribute("role", "toolbar");
  root.setAttribute("aria-label", "编辑表格");
  const button = (parent, label, icon, run) => {
    const control = doc.createElement("button");
    control.type = "button";
    control.title = label;
    control.setAttribute("aria-label", label);
    control.dataset.action = icon;
    control.addEventListener("click", run);
    parent.append(control);
    return control;
  };
  const toggle = button(root, "调整行列数", "grid", () => {
    if (!picker.hidden) return closePicker();
    if (!tiles.length) buildGrid();
    updateSize();
    picker.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    place();
  });
  function closePicker() {
    if (picker.hidden) return false;
    picker.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    input.focus({ preventScroll: true });
    return true;
  }
  toggle.setAttribute("aria-expanded", "false");
  const markers = separator.slice(separator.indexOf("|") + 1).split("|");
  const groups = headers.map((_, i) => {
    const group = doc.createElement("div");
    group.className = "paperlive-column-tools";
    for (const [align, label] of [["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]]) {
      const control = button(group, "第 " + (i + 1) + " 列" + label, align,
        () => apply({ type: "align", column: i, align }));
      control.setAttribute("aria-pressed", String(columnAlignment(markers[i]?.trim() ?? "") === align));
    }
    root.append(group);
    return group;
  });
  const remove = button(root, "删除当前行", "remove", () => apply({ type: "remove", row }));
  remove.disabled = row === 0 || rows <= 2;

  const picker = doc.createElement("div");
  picker.className = "paperlive-table-size";
  picker.hidden = true;
  root.append(picker);
  const grid = doc.createElement("div");
  grid.className = "paperlive-size-grid";
  picker.append(grid);
  const dimensions = doc.createElement("div");
  dimensions.className = "paperlive-dimensions";
  picker.append(dimensions);
  function numberField(label, value, minimum) {
    const field = doc.createElement("input");
    field.type = "number";
    field.value = String(value);
    field.min = String(minimum);
    field.setAttribute("aria-label", label);
    field.title = label;
    dimensions.append(field);
    field.addEventListener("input", updateSize);
    return field;
  }
  const width = numberField("列数", columns, 1);
  dimensions.append("×");
  const height = numberField("行数（含表头）", rows, 2);
  const confirm = button(dimensions, "应用行列数", "resize", resize);
  const hint = doc.createElement("div");
  hint.setAttribute("role", "status");
  picker.append(hint);
  const tiles = [];
  // 频繁按方向键换格时不用反复创建 60 个按钮。
  function buildGrid() {
    for (let y = 1; y <= 10; y++) {
      for (let x = 1; x <= 6; x++) {
        const tile = button(grid, x + " 列 × " + y + " 行", "tile", () => {
          width.value = String(x);
          height.value = String(y);
          updateSize();
        });
        tile.disabled = y === 1;
        tile.tabIndex = -1;
        tiles.push(tile);
      }
    }
  }
  let shrinking = false, confirmed = false;
  function updateSize() {
    confirmed = false;
    const x = width.valueAsNumber, y = height.valueAsNumber;
    shrinking = x < columns || y < rows;
    const valid = Number.isSafeInteger(x) && Number.isSafeInteger(y) && x >= 1 && y >= 2;
    confirm.disabled = !valid || x * y > 100000 || (x === columns && y === rows);
    confirm.textContent = shrinking ? "缩小" : "确定";
    hint.textContent = !valid ? "至少 1 列、2 行（含表头）" :
      x * y > 100000 ? "表格过大，请减少行列数" : shrinking ? "将删除超出范围的行列及内容" : "";
    tiles.forEach((tile, i) => tile.classList.toggle("is-selected", i % 6 < x && Math.floor(i / 6) < y));
  }
  function resize() {
    if (confirm.disabled) return;
    if (shrinking && !confirmed) {
      confirmed = true;
      confirm.textContent = "确认";
      hint.textContent = "再次确认删除超出范围的内容";
      return;
    }
    if (!apply({ type: "resize", columns: width.valueAsNumber, rows: height.valueAsNumber })) {
      hint.textContent = "请先检查表格源码中的分隔符和列数";
    }
  }
  function place() {
    const rect = table.getBoundingClientRect();
    const bounds = view.scrollDOM?.getBoundingClientRect() ?? rect;
    const left = Math.max(rect.left, bounds.left, 4);
    const right = Math.min(rect.right, bounds.right, win.innerWidth - 4);
    const top = Math.max(bounds.top + 2, rect.top - 18);
    root.style.visibility = !rect.width || rect.bottom < bounds.top || rect.top > bounds.bottom ? "hidden" : "";
    root.style.top = top + "px";
    root.style.left = left + "px";
    root.style.width = Math.max(0, right - left) + "px";
    // 窄列上方没有摆放三枚按钮的空间时，仅显示当前列，避免按钮相互覆盖。
    const positions = headers.map(header => header.getBoundingClientRect());
    const compact = positions.some((r, i) => r.width < 68 + (i === 0 || i === columns - 1 ? 25 : 0));
    for (const [i, group] of groups.entries()) {
      const x = Math.min(right - left - 91, Math.max(25, positions[i].left - left + 3));
      group.style.left = x + "px";
      group.hidden = compact && i !== column;
    }
    if (!picker.hidden) {
      picker.classList.toggle("is-above", top + picker.offsetHeight + 30 > win.innerHeight && top > picker.offsetHeight);
    }
  }
  // 工具栏操作不触发单元格的失焦保存。数字框允许正常选择、输入和粘贴。
  root.addEventListener("mousedown", event => {
    if (event.target.tagName !== "INPUT") event.preventDefault();
  });
  root.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!closePicker()) input.focus({ preventScroll: true });
    } else if (event.key === "Enter" && event.target.tagName === "INPUT") {
      event.preventDefault();
      resize();
    }
  });
  doc.body.append(root);
  place();
  doc.addEventListener("scroll", place, true);
  win.addEventListener("resize", place);
  return {
    root, closePicker, focus: () => toggle.focus(),
    destroy() {
      doc.removeEventListener("scroll", place, true);
      win.removeEventListener("resize", place);
      root.remove();
    },
  };
}

// 只在表格外沿拖动。正文区的单击、文字选择和触屏滚动保持原有行为。
function tableDrag(view, container, table, apply) {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  let hover, drag;
  function clearHover() {
    hover?.removeAttribute("data-paperlive-grip");
    hover = null;
  }
  function handle(event) {
    if (event.pointerType === "touch" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
        view.state.readOnly || !view.state.facet(EditorView.editable)) return null;
    const cell = event.target.closest("td, th");
    if (!cell || cell.closest("table") !== table) return null;
    const row = cell.parentElement.rowIndex;
    const rect = cell.getBoundingClientRect();
    if (row === 0 && event.clientY - rect.top <= 5 && table.rows[0].cells.length > 1) {
      return { cell, axis: "column", from: cell.cellIndex };
    }
    if (cell.cellIndex === 0 && row > 0 && event.clientX - rect.left <= 6 && table.rows.length > 2) {
      return { cell, axis: "row", from: row };
    }
    return null;
  }
  function cancel() {
    clearHover();
    if (!drag) return;
    const { marker, id } = drag;
    if (drag.frame) win.cancelAnimationFrame(drag.frame);
    drag = null;
    marker.remove();
    doc.removeEventListener("keydown", escape, true);
    if (container.hasPointerCapture?.(id)) container.releasePointerCapture(id);
  }
  function escape(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }
  function track(event) {
    const { axis, from, marker } = drag;
    const row = axis === "row";
    const rect = table.getBoundingClientRect();
    const bounds = view.scrollDOM.getBoundingClientRect();
    const items = row ? table.rows : table.rows[0].cells;
    const coord = row ? event.clientY : event.clientX;
    const side = row ? "top" : "left", end = row ? "bottom" : "right";
    // 横向滚动由表格容器处理，纵向滚动由笔记处理。只有贴近可见边缘时才滚动。
    const scroller = row ? view.scrollDOM : container;
    const area = row ? bounds : container.getBoundingClientRect();
    const property = row ? "scrollTop" : "scrollLeft";
    const direction = coord < area[side] + 32 ? -1 : coord > area[end] - 32 ? 1 : 0;
    const available = direction < 0 ? rect[side] < area[side] : rect[end] > area[end];
    if (drag.frame) win.cancelAnimationFrame(drag.frame);
    if (direction && available) {
      drag.frame = win.requestAnimationFrame(() => {
        const before = scroller[property];
        scroller[property] += direction * 14;
        if (drag && before !== scroller[property]) track(event);
      });
    }
    const first = row ? 1 : 0;
    // 按行或列的中线定位。只测二分查找经过的几个边界，避免拖动时逐行触发布局。
    let low = first, high = items.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const box = items[mid].getBoundingClientRect();
      if (coord < (box[side] + box[end]) / 2) high = mid;
      else low = mid + 1;
    }
    drag.to = low > from ? low - 1 : low;
    const position = low === items.length ? rect[end] : items[low].getBoundingClientRect()[side];
    marker.hidden = drag.to === from || position < area[side] || position > area[end];
    const left = Math.max(bounds.left, rect.left), top = Math.max(bounds.top, rect.top);
    marker.style.left = (row ? left : position - 1) + "px";
    marker.style.top = (row ? position - 1 : top) + "px";
    marker.style.width = (row ? Math.min(bounds.right, rect.right) - left : 2) + "px";
    marker.style.height = (row ? 2 : Math.min(bounds.bottom, rect.bottom) - top) + "px";
  }
  container.addEventListener("pointermove", event => {
    if (drag) {
      if (event.pointerId === drag.id) track(event);
      return;
    }
    const grip = handle(event);
    if (hover === grip?.cell) return;
    clearHover();
    if (grip) {
      hover = grip.cell;
      hover.dataset.paperliveGrip = grip.axis;
    }
  });
  container.addEventListener("pointerleave", clearHover);
  container.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || event.defaultPrevented) return;
    const grip = handle(event);
    if (!grip) return;
    // 快速切换窗口时指针可能已经失效。拿到捕获权后再创建指示线和监听器。
    try {
      container.setPointerCapture?.(event.pointerId);
    } catch (error) {
      if (error.name === "NotFoundError") return;
      throw error;
    }
    event.preventDefault();
    event.stopPropagation();
    const marker = doc.createElement("div");
    marker.className = "paperlive-table-drop";
    marker.hidden = true;
    doc.body.append(marker);
    drag = { ...grip, id: event.pointerId, source: view.state.doc, marker, to: grip.from };
    doc.addEventListener("keydown", escape, true);
  });
  container.addEventListener("pointerup", event => {
    if (!drag || drag.id !== event.pointerId) return;
    const { from, to, axis, source } = drag;
    const rect = table.getBoundingClientRect();
    const inside = event.clientX >= rect.left - 8 && event.clientX <= rect.right + 8 &&
      event.clientY >= rect.top - 8 && event.clientY <= rect.bottom + 8;
    cancel();
    if (inside && source === view.state.doc && from !== to && view.dom.contains(container) && !view.state.readOnly &&
        view.state.facet(EditorView.editable)) apply({ type: "move", axis, from, to });
  });
  container.addEventListener("pointercancel", cancel);
  container.addEventListener("lostpointercapture", cancel);
  return cancel;
}

function enableTableEditing(view, container, start, field) {
  // 渲染公式时文档可能已被重新加载或切换，旧控件不要再查行号或接管焦点。
  if (!view.dom.contains(container) || start > view.state.doc.length) return;
  const table = container.querySelector("table");
  if (!table?.rows.length) return;
  const cells = [...table.rows].flatMap(row => [...row.cells]);
  const first = view.state.doc.lineAt(start).number;
  const last = first + table.rows.length;
  if (last > view.state.doc.lines) return;
  sizeTableColumns(table);
  view.requestMeasure?.();
  let finish, tools, editStructure;
  const cancelDrag = tableDrag(view, container, table, action => {
    if (finish) return editStructure(action);
    const changes = tableChange(view.state.doc, first, last, null, action);
    if (changes) view.dispatch({ changes, userEvent: "input.table" });
  });
  tableNavigation.set(container, {
    first, last,
    destroy() {
      finish = null;
      cancelDrag();
      tools?.destroy();
    },
    enter(down, x) {
      const row = table.rows[down ? 0 : table.rows.length - 1];
      const cell = [...row.cells].find(cell => cell.getBoundingClientRect().right >= x) ?? row.cells[row.cells.length - 1];
      if (!cell || finish) return false;
      const rect = cell.getBoundingClientRect();
      const point = pointerOffset(cell, { clientX: x, clientY: down ? rect.top + 10 : rect.bottom - 10 });
      edit(cells.indexOf(cell), { offset: point?.before.length ?? 0, last: !down, entry: view.state.selection.main.head });
      return Boolean(finish);
    },
  });
  function edit(index, pointer) {
    const cell = cells[index];
    if (!cell || view.state.readOnly || !view.state.facet(EditorView.editable)) return;
    const doc = view.state.doc;
    const row = cell.parentElement.rowIndex;
    const column = cell.cellIndex;
    const range = cellRange(doc, start, row, column);
    if (!range) return;
    const draft = cellText(range.value);
    const input = container.ownerDocument.createElement("textarea");
    input.rows = 1;
    input.className = "paperlive-cell-input";
    input.setAttribute("aria-label", "表格第 " + (row + 1) + " 行第 " + (column + 1) + " 列");
    input.value = draft.text;
    const original = [...cell.childNodes];
    // 换成 textarea 后，短列的最小内容宽度会消失。按实际分栏比例固定表头，离开时恢复。
    const headers = [...table.rows[0].cells];
    const widths = headers.map(header => header.getBoundingClientRect().width);
    const total = widths.reduce((sum, width) => sum + width, 0);
    const previous = headers.map(header => header.style.width);
    const layout = table.style.tableLayout;
    if (total) {
      table.style.tableLayout = "fixed";
      headers.forEach((header, i) => { header.style.width = 100 * widths[i] / total + "%"; });
    }
    cell.replaceChildren(input);
    const autosize = !container.ownerDocument.defaultView.CSS?.supports?.("field-sizing", "content");
    function resize() {
      if (autosize) {
        input.style.height = "auto";
        input.style.height = input.scrollHeight + "px";
      }
      view.requestMeasure?.();
    }
    resize();
    let typed = false;
    input.addEventListener("input", () => {
      typed = true;
      resize();
    });
    finish = (save, { next, focus = true, nextPointer, insertRow = false, structure } = {}) => {
      if (!finish || !cell.contains(input)) return;
      finish = null;
      editStructure = null;
      tools?.destroy();
      tools = null;
      // 点击、取消和外部同步都不能触发对旧偏移的写入。
      const value = draft.markdown(input.value);
      cell.replaceChildren(...original);
      table.style.tableLayout = layout;
      headers.forEach((header, i) => { header.style.width = previous[i]; });
      if (!view.state.doc.eq(doc) || !view.dom.contains(container)) return;
      if (save && (structure || insertRow || value !== range.value) && !view.state.readOnly && view.state.facet(EditorView.editable)) {
        const changes = [];
        if (structure) changes.push(structure);
        else if (value !== range.value) changes.push({ from: range.from, to: range.to, insert: value });
        if (insertRow) {
          // 表头的下一行是对齐标记。保留这行，单元格修改和插行共用一次撤销。
          const after = doc.line(first + row + 1);
          const prefix = nestedTableLinePattern.exec(after.text)[1];
          changes.push({ from: after.to, insert: "\n" + prefix + "|" + "   |".repeat(table.rows[0].cells.length) });
        }
        const pending = { start, index: next, pointer: nextPointer };
        const follow = insertRow || Boolean(structure) || Boolean(cells[next]);
        if (follow) nextCell.set(view, pending);
        // 重绘长表时，CodeMirror 可能先按一行高度估算它，导致整张表被回收。
        // 把目标块留在渲染范围，再由新单元格将光标滚到可见位置。
        view.dispatch({
          changes, userEvent: structure ? "input.table" : insertRow ? "input.insert" : "input.type",
          effects: follow ? EditorView.scrollIntoView(start) : [],
        });
        if (follow) {
          pending.doc = view.state.doc;
          return;
        }
      } else if (cells[next]) {
        edit(next, nextPointer);
        return;
      }
      if (focus) view.focus();
    };
    const changeTable = action => {
      // 标签切换、同步或外部修改后，旧工具栏绝不能把过期的草稿写回文档。
      if (!finish || !view.state.doc.eq(doc) || !view.dom.contains(container) ||
          view.state.readOnly || !view.state.facet(EditorView.editable)) return false;
      const structure = tableChange(doc, first, last, { ...range, insert: draft.markdown(input.value) }, action);
      if (!structure) return false;
      const newColumns = action.columns ?? headers.length;
      const newRows = action.rows ?? table.rows.length - Number(action.type === "remove");
      const nextRow = action.axis === "row" ? movedIndex(row, action.from, action.to) : Math.min(row, newRows - 1);
      const nextColumn = action.axis === "column" ? movedIndex(column, action.from, action.to) : Math.min(column, newColumns - 1);
      const next = nextRow * newColumns + nextColumn;
      const nextPointer = { caret: action.type === "remove" ? 0 : input.selectionStart };
      finish(true, { structure, next, nextPointer });
      return true;
    };
    editStructure = changeTable;
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const key = event.key;
      if (key === "Escape" && tools?.closePicker()) {
        event.preventDefault();
        return;
      }
      if (event.altKey) {
        if (key === "F10" && tools) {
          event.preventDefault();
          tools.focus();
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && key === "Backspace") {
        event.preventDefault();
        changeTable({ type: "remove", row });
        return;
      }
      // 表格操作后焦点落在新输入框。它还没有自己的撤销栈，此时由对应笔记撤销整次操作。
      if (!typed && (event.metaKey || event.ctrlKey) && key.toLowerCase() === "z") {
        const editor = editorInfoField && view.state.field(editorInfoField, false)?.editor;
        const command = event.shiftKey ? "redo" : "undo";
        if (typeof editor?.[command] === "function" && view.state.doc.eq(doc)) {
          event.preventDefault();
          finish?.(false);
          editor[command]();
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && key !== "Enter") return;
      if (key === "Enter" && event.shiftKey) return;
      if ((key === "Enter" && (event.metaKey || event.ctrlKey)) ||
          (key === "Tab" && !event.shiftKey && index === cells.length - 1)) {
        event.preventDefault();
        const target = (row + 1) * table.rows[0].cells.length + (key === "Tab" ? 0 : column);
        finish?.(true, { next: target, insertRow: true });
        return;
      }
      if (!event.shiftKey && (key === "ArrowUp" || key === "ArrowDown") &&
          (input.selectionStart === input.selectionEnd ||
           (input.selectionStart === 0 && input.selectionEnd === input.value.length))) {
        const down = key === "ArrowDown";
        const step = down ? 1 : -1;
        const [left, right] = cellEdge(input, down);
        const position = down ? input.selectionEnd : input.selectionStart;
        if (position < left || position > right) return;
        const adjacent = table.rows[row + step]?.cells[column];
        if (adjacent) {
          event.preventDefault();
          const nextPointer = { offset: position - left, last: !down, entry: pointer?.entry };
          finish?.(true, { next: cells.indexOf(adjacent), nextPointer });
        } else {
          const preview = view.state.field(field, false)?.index;
          if (!preview || !doc.eq(view.state.doc)) return;
          const neighbor = blockNeighbor(doc, down ? last : first, step, preview.spacing);
          if (!neighbor) return;
          event.preventDefault();
          const entering = preview.fences.get(neighbor.number);
          const goal = input.getBoundingClientRect().left - view.contentDOM.getBoundingClientRect().left;
          const back = pointer?.entry >= neighbor.from && pointer.entry <= neighbor.to;
          finish?.(true, { focus: false });
          if (entering) {
            moveToBlockLine(view, view.state.doc.line(neighbor.number + step), step, goal, entering);
            view.focus();
            return;
          }
          const line = view.state.doc.line(neighbor.number);
          const prefix = /^(?:[ \t]*>[ \t]?)+/.exec(line.text)?.[0].length ?? 0;
          const anchor = back ? line.from + pointer.entry - neighbor.from : down ? line.from + prefix : line.to;
          view.dispatch({ selection: { anchor }, scrollIntoView: true });
          view.focus();
        }
        return;
      }
      if (!event.shiftKey && input.selectionStart === input.selectionEnd &&
          ((key === "ArrowLeft" && input.selectionStart === 0) ||
           (key === "ArrowRight" && input.selectionEnd === input.value.length))) {
        const left = key === "ArrowLeft";
        const next = index + (left ? -1 : 1);
        if (!cells[next]) return;
        event.preventDefault();
        finish?.(true, { next, nextPointer: { offset: left ? Infinity : 0, last: left } });
        return;
      }
      if (!["Enter", "Tab", "Escape"].includes(key)) return;
      event.preventDefault();
      const next = event.key === "Tab" ? index + (event.shiftKey ? -1 : 1) : undefined;
      finish?.(event.key !== "Escape", { next });
    });
    const leave = event => {
      if (!cell.contains(input) || event.relatedTarget === input || tools?.root.contains(event.relatedTarget)) return;
      finish?.(true, { focus: false });
    };
    if (container.isConnected) {
      tools = tableTools(view, table, input, doc.line(first + 1).text, row, column, changeTable);
      tools.root.addEventListener("focusout", leave);
    }
    input.addEventListener("blur", leave);
    input.focus({ preventScroll: true });
    if (pointer === undefined) {
      input.select();
    } else if (pointer?.caret != null) {
      input.setSelectionRange(pointer.caret, pointer.caret);
    } else if (pointer?.last !== undefined) {
      const [left, right] = cellEdge(input, pointer.last);
      const caret = Math.min(right, left + pointer.offset);
      input.setSelectionRange(caret, caret);
    } else {
      let caret = draft.text.length;
      if (pointer && draft.text.startsWith(pointer.before)) caret = pointer.before.length;
      else if (pointer?.text) {
        const at = draft.text.indexOf(pointer.text);
        if (at >= 0 && at === draft.text.lastIndexOf(pointer.text)) caret = at + pointer.offset;
      }
      input.setSelectionRange(caret, caret);
    }
    if (pointer === undefined || pointer?.last !== undefined || pointer?.caret != null) {
      // 编辑器先滚动到重新挂载的表格，再定位实际单元格。切换焦点后不再抢回滚动位置。
      const reveal = () => {
        if (input.ownerDocument.activeElement === input) {
          input.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        }
      };
      reveal();
      view.requestMeasure?.({ read: () => null, write: () => Promise.resolve().then(reveal) });
    }
  }

  container.addEventListener("mousedown", event => {
    if (event.button !== 0 || event.target.closest("a, button, input, textarea")) return;
    const index = cells.indexOf(event.target.closest("th, td"));
    event.preventDefault();
    if (event.altKey || index < 0) {
      finish?.(true);
      view.dispatch({ selection: { anchor: start } });
      view.focus();
    } else {
      const pointer = pointerOffset(cells[index], event);
      if (finish) finish(true, { next: index, nextPointer: pointer });
      else edit(index, pointer);
    }
  });
  const pending = nextCell.get(view);
  if (pending?.start === start && view.dom.contains(container)) {
    nextCell.delete(view);
    if (pending.doc === view.state.doc) edit(pending.index, pending.pointer);
  }
}

// 外层列表带着整条引用竖线移动，引用内的列表只需要缩进内容。
function quoteIndent(line, lists, inner) {
  const levels = /^[ \t>]*/.exec(line)[0].split(">");
  if (levels.length === 1) return { lists, inner: 0, depth: 0 };
  return { lists, inner: inner ?? Math.floor(indentColumns(levels.at(-1)) / 4), depth: levels.length - 1 };
}

function sameIndent(left, right) {
  return left === right || (left != null && right != null && left.lists === right.lists &&
    left.inner === right.inner && left.depth === right.depth);
}

function applyQuoteIndent(element, indent) {
  element.style.setProperty("--paperlive-outer-lists", indent.lists);
  element.style.setProperty("--paperlive-inner-lists", indent.inner);
  element.style.setProperty("--paperlive-quote-depth", indent.depth);
}

class NestedTableWidget extends WidgetType {
  constructor(plugin, markdown, start, indent) {
    super();
    this.plugin = plugin;
    this.markdown = markdown;
    this.start = start;
    this.indent = indent;
  }

  eq(other) {
    return this.markdown === other.markdown && this.start === other.start &&
      sameIndent(this.indent, other.indent);
  }

  destroy(container) {
    tableNavigation.get(container)?.destroy();
    tableNavigation.delete(container);
  }

  toDOM(view) {
    const container = view.dom.ownerDocument.createElement("div");
    container.className = "typora-quote-table markdown-rendered";
    if (!this.indent.depth) container.classList.add("paperlive-list-table");
    applyQuoteIndent(container, this.indent);
    void MarkdownRenderer.renderMarkdown(this.markdown, container, "", this.plugin)
      .then(() => renderFormulas(container, this.markdown))
      .then(() => enableTableEditing(view, container, this.start, this.plugin.previewField))
      .catch(error => console.warn("Paperlive: nested table rendering failed", error));
    return container;
  }
}

function getNestedTable(doc, firstLineNumber, lists, inner) {
  if (firstLineNumber >= doc.lines) return null;
  const header = doc.line(firstLineNumber);
  const headerMatch = nestedTableLinePattern.exec(header.text);
  if (!headerMatch) return null;
  const separator = doc.line(firstLineNumber + 1);
  const separatorMatch = nestedTableLinePattern.exec(separator.text);
  if (!separatorMatch || separatorMatch[1] !== headerMatch[1] ||
      !tableSeparatorPattern.test(separatorMatch[2])) return null;

  const rows = [headerMatch[2], separatorMatch[2]];
  let lastLine = separator;
  for (let number = firstLineNumber + 2; number <= doc.lines; number++) {
    const line = doc.line(number);
    const match = nestedTableLinePattern.exec(line.text);
    if (!match || match[1] !== headerMatch[1]) break;
    rows.push(match[2]);
    lastLine = line;
  }
  return {
    from: header.from,
    to: lastLine.to,
    lastLineNumber: lastLine.number,
    markdown: rows.join("\n"),
    indent: quoteIndent(headerMatch[1], lists, inner),
  };
}

// Obsidian 会把引用里的 > 也交给 MathJax。只移除与开头同层的标记，
// 防止把公式本身的 >、矩阵换行或外层引用之外的文字一同吞掉。
function displayBlock(lines, index, from) {
  const opening = /^([ \t]*(?:>[ \t]*)*)(\$\$|\\\[)[ \t]*$/.exec(lines[index]);
  if (!opening) return null;
  const depth = opening[1].split(">").length - 1;
  const prefix = quotePrefix(depth);
  const stop = opening[2] === "$$" ? "$$" : "\\]";
  const content = [];
  let to = from + lines[index].length;
  for (let next = index + 1; next < lines.length; next++) {
    const line = lines[next];
    const marker = prefix.exec(line);
    if (!marker) break;
    const body = line.slice(marker[0].length);
    to += 1 + line.length;
    if (body.trim() === stop) {
      const tex = content.join("\n").trim();
      if (!tex) return null;
      return {
        from, to, tex, display: true, block: true, quoted: depth > 0, lastIndex: next,
        native: opening[2] === "$$", depth,
        editAt: from + lines[index].length + 1 + prefix.exec(lines[index + 1])[0].length,
      };
    }
    if (!body.trim() || body.trim() === opening[2]) break;
    content.push(body);
  }
  return null;
}

// 代码框内最多去掉开围栏自带的空格，额外的缩进和 > 都是代码。
function quotePrefix(depth, indent = 0) {
  return new RegExp("^(?:[ \\t]*>[ \\t]?){" + depth + "}" + (indent ? " {0," + indent + "}" : ""));
}

const codeIndentPrefix = /^(?: {4}| {0,3}\t)/;

// 编辑和阅读共用代码区间。未闭合的引用围栏在离开引用时结束，不能遮住后续正文。
function codeSections(lines) {
  const sections = new Map();
  let offset = 0;
  let listIndent = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const from = offset;
    offset += line.length + 1;
    // 缩进代码不能打断段落。列表的缩进属于条目，不能当作顶层代码。
    const indentWidth = indentColumns(line);
    if (line.trim() && indentWidth < listIndent) listIndent = 0;
    if (!listIndent && indentWidth < 4) {
      const marker = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]/.exec(line);
      if (marker) listIndent = marker[0].length;
    }
    if (!listIndent && indentWidth >= 4 && line.trim() && (!index || !lines[index - 1].trim())) {
      // 代码中间的空行逐行保留，末尾的空行留给相邻块计算间距。
      let lastIndex = index;
      for (let next = index + 1; next < lines.length; next++) {
        if (!lines[next].trim()) continue;
        if (!codeIndentPrefix.test(lines[next])) break;
        lastIndex = next;
      }
      for (let next = index + 1; next <= lastIndex; next++) offset += lines[next].length + 1;
      sections.set(index, { from, to: offset - 1, lastIndex, indented: true });
      index = lastIndex;
      continue;
    }
    const frontmatter = index === 0 && /^---[ \t]*$/.test(line);
    // 围栏可以紧接在列表标记后。未闭合时只读到该条目的末尾，
    // 否则结束围栏会被反认成开头，后面的引用、公式和空行都会丢失。
    const item = listIndent && indentWidth < listIndent + 4 &&
      /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}(?=\x60{3,}|~{3,})/.exec(line);
    const itemWidth = item ? indentColumns(item[0].replace(/\S/g, " ")) : 0;
    const fenceLine = item ? line.slice(item[0].length) : line;
    const opening = /^([ \t]*(?:>[ \t]*)*)(\x60{3,}|~{3,})[ \t]*(\S*)/.exec(fenceLine);
    if (!frontmatter && !opening) continue;
    // 反引号围栏的语言说明中不能再出现反引号。
    if (opening?.[2][0] === "\x60" && fenceLine.includes("\x60", opening[1].length + opening[2].length)) continue;
    const depth = frontmatter ? 0 : opening[1].split(">").length - 1;
    const indent = depth ? /^ */.exec(opening[1].replace(quotePrefix(depth), ""))[0].length : 0;
    const prefix = quotePrefix(depth, indent);
    const close = frontmatter ? /^(?:---|\.\.\.)\s*$/ :
      new RegExp("^[ \\t]*" + opening[2][0] + "{" + opening[2].length + ",}[ \\t]*$");
    const rows = [];
    let lastIndex = index;
    let closed = false;
    for (let next = index + 1; next < lines.length; next++) {
      if (itemWidth && lines[next].trim() && indentColumns(lines[next]) < itemWidth) break;
      const marker = prefix.exec(lines[next]);
      if (!marker) break;
      const body = lines[next].slice(marker[0].length);
      if (depth) rows.push({ at: offset + marker[0].length, body });
      offset += lines[next].length + 1;
      lastIndex = next;
      if (close.test(body)) {
        if (depth) rows.pop();
        closed = true;
        break;
      }
    }
    if (frontmatter && !closed) {
      offset = from + line.length + 1;
      continue;
    }
    const language = opening?.[3].toLowerCase();
    // Mermaid 等交互块仍由原有处理器接管。
    const code = !frontmatter && closed && lastIndex > index + 1 &&
      !/^(mermaid|dataview(js)?|query|ad-.*|tasks|chart)$/.test(language);
    const preview = code && depth > 0;
    const ordinary = code && !item && /^ {0,3}$/.test(opening[1]);
    sections.set(index, {
      from, to: offset - 1, lastIndex, rows, language, preview, ordinary, depth, indent,
      fenced: !frontmatter && !depth && closed,
    });
    index = lastIndex;
  }
  return sections;
}

// Prism 同时支持 Python 2 和 3。实时阅览按 Python 3 区分内置函数和普通名称。
// 只标记有差异的词，保留 Prism 的节点、类名和可复制的原文。
function markPythonTokens(element) {
  const legacy = /^(?:apply|basestring|buffer|cmp|coerce|execfile|file|intern|long|raw_input|reduce|reload|unichr|unicode|xrange)$/;
  const dot = node => node?.matches?.(".token.punctuation") && node.textContent === ".";
  // Prism 在装饰器和格式说明中保留了纯文本。只给需要单独着色的部分加标记，
  // 不重新解析 HTML，也不替换 Prism 的元素。再次处理时跳过已经包裹的部分。
  function highlightText(node, pattern, classify) {
    if (node?.nodeType !== 3) return;
    const doc = node.ownerDocument;
    let fragment, offset = 0;
    for (const match of node.data.matchAll(pattern)) {
      const kind = classify(match);
      if (!kind) continue;
      fragment ??= doc.createDocumentFragment();
      const span = doc.createElement("span");
      span.dataset.paperlivePython = kind;
      span.textContent = match[0];
      fragment.append(node.data.slice(offset, match.index), span);
      offset = match.index + match[0].length;
    }
    if (fragment) {
      fragment.append(node.data.slice(offset));
      node.replaceWith(fragment);
    }
  }
  for (const code of element.querySelectorAll("pre :is(code, .paperlive-code-row):is(.language-python, .language-py)")) {
    // 不完整的摘录里，Prism 把未闭合的三引号分成了空字符串和一个孤立引号。
    // 只在整块高亮时延续到末尾，逐行渲染的引用可能在下一行闭合。
    const source = code.textContent;
    if (code.matches("code") && /"""|'''/.test(source)) {
      for (const token of code.querySelectorAll(":scope > .token.string")) {
        if (!/^(?:""|'')$/.test(token.textContent) ||
            !token.nextSibling?.data?.startsWith(token.textContent[0])) continue;
        const tail = code.ownerDocument.createElement("span");
        tail.dataset.paperlivePython = "string-tail";
        while (token.nextSibling) tail.append(token.nextSibling);
        code.append(tail);
        break;
      }
    }
    if (/\b(?:self|cls)\b|[!?\x60]/.test(source)) {
      for (const node of [...code.childNodes]) {
        highlightText(node, /(?<![\p{L}\p{N}_.])(?:self|cls)(?![\p{L}\p{N}_])|[!?\x60]/gu, match => {
          if (match[0] === "!") return "symbol";
          if (match[0] === "?") return "error";
          if (match[0] === "\x60") return "punctuation";
          return !match.index && dot(node.previousSibling) ? null : "receiver";
        });
      }
    }
    for (const decorator of code.querySelectorAll(".token.decorator")) {
      highlightText(decorator.firstChild, /^@[\p{L}\p{N}_]+/gu, () => "decorator");
    }
    for (const spec of code.querySelectorAll(".token.format-spec")) {
      // 切片里的冒号也会被 Prism 识别成格式说明。
      for (const node of [...spec.childNodes]) {
        highlightText(node, /\d*\.\d+|[1-9]\d*|0|%|\]/g, match => {
          if (match[0] === "%") return "symbol";
          if (match[0] === "]" || (match[0] === "0" && /\d/.test(node.data[match.index + 1]))) return "punctuation";
          return "number";
        });
      }
    }
    // 代码摘录和输出日志经常省略前文。只检查顶层标点，字符串、注释、
    // 插值表达式内部的括号都不参与。逐行处理的引用无法判断跨行配对。
    const closing = { "(": ")", "[": "]", "{": "}" };
    const expected = [];
    const complete = code.matches("code");
    for (const token of code.querySelectorAll(":scope > .token.punctuation")) {
      const value = token.textContent;
      if (value === ".") {
        // 带单位的小数可能被 Prism 分成整数、点和普通文本。
        const next = token.nextSibling;
        if (next?.matches?.(".token.number") || /^\d/.test(next?.data)) {
          token.dataset.paperlivePython = "number";
          highlightText(next, /^\d+/g, () => "number");
        }
      } else if (complete && closing[value]) expected.push(closing[value]);
      else if (complete && /^[)\]}]$/.test(value)) {
        if (expected.at(-1) === value) expected.pop();
        else token.dataset.paperlivePython = "error";
      }
    }
    if (/\b0\d/.test(source)) {
      for (const number of code.querySelectorAll(":scope > .token.number")) {
        if (/^0\d+$/.test(number.textContent)) highlightText(number.firstChild, /^0+(?=\d)/g, () => "error");
      }
    }
    for (const token of code.querySelectorAll(".token.keyword, .token.builtin")) {
      if (dot(token.previousSibling) || legacy.test(token.textContent)) {
        token.dataset.paperlivePython = "property";
      } else if (token.textContent === "print" || token.textContent === "exec") {
        token.dataset.paperlivePython = "builtin";
      }
    }
    // Ellipsis 在 Prism 中是三个独立的点。只匹配相邻节点，跳过字符串和注释。
    if (!source.includes("...")) continue;
    for (const first of code.querySelectorAll(".token.punctuation")) {
      if (!dot(first) || first.dataset.paperlivePython === "operator") continue;
      const second = first.nextSibling;
      if (!dot(second) || !dot(second.nextSibling)) continue;
      for (const part of [first, second, second.nextSibling]) part.dataset.paperlivePython = "operator";
    }
  }
}

class QuotedCodeWidget extends WidgetType {
  constructor(section, indent) {
    super();
    this.section = section;
    this.indent = indent;
  }

  eq(other) {
    const { from, language, rows } = this.section;
    return from === other.section.from && language === other.section.language && sameIndent(this.indent, other.indent) &&
      rows.length === other.section.rows.length && rows.every((row, index) =>
        row.body === other.section.rows[index].body && row.at === other.section.rows[index].at);
  }

  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const container = doc.createElement("div");
    container.className = "paperlive-quote-code markdown-rendered";
    applyQuoteIndent(container, this.indent);
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    container.append(pre);
    pre.append(code);
    const { rows, language } = this.section;
    const spans = rows.map(({ body }, index) => {
      if (index) code.append("\n");
      const span = doc.createElement("span");
      span.className = "paperlive-code-row";
      span.textContent = body;
      code.append(span);
      return span;
    });
    if (language && typeof loadPrism === "function") {
      void loadPrism().then(prism => {
        if (!Object.hasOwn(prism.languages, language) || !view.dom.contains(container)) return;
        for (const span of spans) {
          span.classList.add("language-" + language);
          prism.highlightElement(span);
        }
        markPythonTokens(container);
        view.requestMeasure();
      }).catch(error => console.warn("Paperlive: code highlight unavailable", error));
    }
    container.addEventListener("mousedown", event => {
      if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      const row = spans.indexOf(event.target.closest(".paperlive-code-row"));
      const source = rows[Math.max(0, row)];
      const column = row >= 0 ? pointerOffset(spans[row], event)?.before.length ?? 0 : 0;
      view.dispatch({ selection: { anchor: source.at + Math.min(column, source.body.length) } });
      view.focus();
    });
    return container;
  }
}

// 按文档顺序编号。按 DOM 计数会随着 CodeMirror 滚出视口、回收元素而跳号。
function indexBlocks(lines, sections = codeSections(lines)) {
  const blocks = new Map();
  let position = 0;
  let number = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const from = position;
    position += line.length + 1;
    const section = sections.get(index);
    if (section) {
      position = section.to + 1;
      index = section.lastIndex;
      continue;
    }
    if (!line.includes("$$") && !line.includes("\\[")) continue;
    const block = displayBlock(lines, index, from);
    if (!block) continue;
    if (!/\\(?:tag|notag|nonumber|label)\b/.test(block.tex)) block.number = ++number;
    blocks.set(index, block);
    position = block.to + 1;
    index = block.lastIndex;
  }
  return blocks;
}

// 从 Markdown 原文识别分隔符。阅读视图已把 \(x\) 和普通 (x) 都变成了 (x)。
function findMath(text, sections) {
  if (!text.includes("\\(") && !text.includes("\\[")) return [];
  const formulas = [];
  let from = 0;
  for (const section of (sections || codeSections(text.split("\n"))).values()) {
    scanMath(text.slice(from, section.from), from, formulas);
    from = section.to + 1;
  }
  scanMath(text.slice(from), from, formulas);
  return formulas;
}

function scanMath(text, offset, formulas) {
  const tokens = /`+|\\(?:\\|\(|\[)|\$\$?|\[\[|!\[|<(?=[a-z!/])|\]\(/gi;
  let token;
  while ((token = tokens.exec(text))) {
    const mark = token[0];
    const start = tokens.lastIndex;
    if (mark === "\\\\") continue;
    if (mark !== "\\(" && mark !== "\\[") {
      // 保留行内代码、原生数学、双链、图片和链接目标中的字面量。
      const stop = { "[[": "]]", "![": "]", "<": ">", "](": ")" }[mark] || mark;
      const end = text.indexOf(stop, start);
      if (end >= 0 && (mark === "$$" || !text.slice(start, end).includes("\n"))) {
        tokens.lastIndex = end + stop.length;
      }
      continue;
    }
    const display = mark === "\\[";
    const stop = display ? "\\]" : "\\)";
    let end = start;
    for (; end < text.length; end++) {
      if (text.startsWith(stop, end)) break;
      if (text[end] === "\n" && (!display || /^\n[ \t]*\r?\n/.test(text.slice(end, end + 256)))) break;
      if (text.startsWith(mark, end)) break;
      if (text[end] === "\\") end++;
    }
    if (!text.startsWith(stop, end)) continue;
    const tex = text.slice(start, end).trim();
    if (!tex) continue;
    tokens.lastIndex = end + 2;
    formulas.push({ from: offset + token.index, to: offset + end + 2, tex, display });
  }
}

function typeset(source, formula, doc) {
  const span = doc.createElement("span");
  span.className = formula.display ? "paperlive-math is-display" : "paperlive-math";
  try {
    const math = renderMath(formula.tex, formula.display);
    if (!math.querySelector("mjx-merror, [data-mjx-error]")) {
      span.appendChild(math);
      return span;
    }
  } catch (error) {
    console.warn("Paperlive: math rendering failed", error);
  }
  span.textContent = source;
  return span;
}

// CodeMirror 在不可编辑的行内控件两侧各放一张零宽图片定位光标。开头的图片
// 如果单独留在上一行，垂直移动会跳过公式所在的整行。让外层标记先于替换生效，
// 同时保留替换相对原生反斜杠装饰的优先级。进入 TeX 时两层装饰一起撤掉。
const inlineMathRun = Decoration.mark({ class: "paperlive-math-run", inclusive: true, reveal: "math-run" });
inlineMathRun.startSide = Decoration.replace({ inclusiveStart: true }).startSide - 1;

// 只给比整栏还长的公式提供横向滚动。普通公式设置 overflow 会改变行内基线。
const measureInlineMath = {
  read(view) {
    const changes = [];
    for (const run of view.contentDOM.querySelectorAll(".paperlive-math-run")) {
      const widget = run.querySelector(".paperlive-formula-editor");
      if (!widget || !run.clientWidth) continue;
      const wide = Math.max(run.scrollWidth, widget.scrollWidth) > run.clientWidth + 1;
      if (wide !== widget.classList.contains("paperlive-wide-formula")) changes.push({ widget, wide });
    }
    return changes;
  },
  write(changes) {
    for (const { widget, wide } of changes) widget.classList.toggle("paperlive-wide-formula", wide);
  },
};

class FormulaWidget extends WidgetType {
  constructor(source, formula, indent) {
    super();
    this.source = source;
    this.formula = formula;
    this.indent = indent;
  }

  eq(other) {
    return this.source === other.source && this.formula.from === other.formula.from &&
      this.formula.number === other.formula.number && sameIndent(this.indent, other.indent);
  }

  toDOM(view) {
    const element = view.dom.ownerDocument.createElement(this.formula.block ? "div" : "span");
    element.className = "paperlive-formula-editor";
    if (this.formula.block) element.classList.add("paperlive-equation");
    if (this.formula.number) element.dataset.paperliveNumber = this.formula.number;
    if (this.formula.quoted) {
      element.classList.add("paperlive-quoted-formula");
      applyQuoteIndent(element, this.indent);
    }
    // CodeMirror 会复用视口内的 DOM，创建控件时就附上排版结果。
    element.appendChild(typeset(this.source, this.formula, element.ownerDocument));
    element.addEventListener("mousedown", event => {
      if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.formula.editAt ?? this.formula.from + 2 } });
      view.focus();
    });
    void finishRenderMath().then(() => {
      if (view.dom.contains(element)) view.requestMeasure(this.formula.block ? undefined : measureInlineMath);
    }).catch(error => console.warn("Paperlive: MathJax unavailable", error));
    return element;
  }
}

// 有的渲染器会在 <br> 后保留换行字符。若整段使用 pre-wrap，会多显示一行。
// 只标记正文内部连续的普通空格，保留 Markdown、复制文本和原有换行节点。
function preserveReadingSpaces(element) {
  if (!element.textContent.includes("  ")) return;
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, 4);
  const ranges = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.data.includes("  ")) continue;
    const parent = node.parentElement;
    if (!parent?.closest("p, li") ||
        parent.closest("code, pre, script, style, textarea, mjx-container, .math, .paperlive-math, .cm-editor, .paperlive-spaces")) continue;
    for (const match of node.data.matchAll(/ {2,}/g)) {
      // 加粗文字、链接或行内代码会把同一行拆成多个节点。排除换行边界的缩进。
      const end = match.index + match[0].length;
      const before = node.data[match.index - 1] ?? node.previousSibling?.textContent?.at(-1);
      const after = node.data[end] ?? node.nextSibling?.textContent?.[0];
      if (!before || !after || /\s/.test(before + after)) continue;
      const range = doc.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, end);
      ranges.push(range);
    }
  }
  for (const range of ranges.reverse()) {
    const spaces = doc.createElement("span");
    spaces.className = "paperlive-spaces";
    range.surroundContents(spaces);
  }
}

// 中文标点两侧常不留空格。Typora 把冒号、右括号等后的 ** 当作结束标记，
// CommonMark 则可能把下一段正文嵌进粗体。只接管独立成对、内部没有其他语法的标记。
function cjkStrongPairs(text) {
  if (!text.includes("**") || !/\p{Script=Han}/u.test(text)) return [];
  const hide = raw => "\0".repeat(raw.length);
  const plain = text.replace(inlineImages, hide).replace(linkLiterals, hide).replace(inlineLink, hide);
  const pairs = [];
  let ambiguous = false;
  for (const match of plain.matchAll(/(?<![\\*])\*\*(?![\s*])([^*\0\r\n]*?[^\s*\0])\*\*(?!\*)/gu)) {
    const from = match.index, to = from + match[0].length;
    if (/[<\\\[\]]/.test(match[1])) continue;
    const before = plain[from - 1] ?? "", after = plain[to] ?? "";
    const repair = /[\p{L}\p{N}]/u.test(after) && /[：，、。！？；”’（）「」『』】》)!.?]/.test(match[1].at(-1)) ||
      /[\p{L}\p{N}]/u.test(before) && /[“‘（）」』「『【《(]/.test(match[1][0]);
    if (repair) ambiguous = true;
    pairs.push({ from, to, repair });
  }
  return ambiguous ? pairs : [];
}

// 只修正和源文完全对应的文本节点。保留链接、公式、代码以及其他插件创建的控件。
function repairReadingStrong(element, source) {
  const spans = new Set();
  for (const line of source.split(/\r?\n/)) {
    for (const pair of cjkStrongPairs(line)) {
      spans.add(line.slice(pair.from, pair.to));
    }
  }
  if (!spans.size) return;
  const excluded = "code, pre, a, script, style, textarea, .callout, .cm-editor, .math, mjx-container, .paperlive-math";
  const doc = element.ownerDocument;
  // 软换行可能渲染为换行符或 br，编辑器写入的引用符和列表缩进只存在于原文。
  const joined = source.replace(/\r?\n(?:[ \t]*>)*[ \t]*/g, "");
  for (const inner of element.querySelectorAll("strong")) {
    const outer = inner.parentElement;
    const left = inner.previousSibling, right = inner.nextSibling;
    if (!outer || inner.closest(excluded) || inner.querySelector(":not(br)") ||
        left?.nodeType !== 3 || right?.nodeType !== 3) continue;
    const nested = outer.matches("strong") && outer.childNodes.length === 3;
    const first = nested ? left.data : /\*\*([^*\n]+)$/.exec(left.data)?.[1];
    const last = nested ? right.data : /^([^*\n]+)\*\*/.exec(right.data)?.[1];
    if (!first || !last || !spans.has("**" + first + "**")) continue;
    const original = "**" + first + "**" + inner.textContent.replace(/\r?\n/g, "") + "**" + last + "**";
    if (!joined.includes(original)) continue;
    const start = doc.createElement("strong"), end = doc.createElement("strong");
    start.textContent = first;
    end.textContent = last;
    if (!nested) {
      left.deleteData(left.length - first.length - 2, first.length + 2);
      right.deleteData(0, last.length + 2);
    }
    (nested ? outer : inner).replaceWith(start, ...inner.childNodes, end);
  }
  const walker = doc.createTreeWalker(element, 4);
  const replacements = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.data.includes("**") || node.parentElement.closest(excluded)) continue;
    for (const pair of cjkStrongPairs(node.data)) {
      if (spans.has(node.data.slice(pair.from, pair.to))) replacements.push({ node, ...pair });
    }
  }
  for (const { node, from, to } of replacements.reverse()) {
    const bold = doc.createElement("strong");
    bold.textContent = node.data.slice(from + 2, to - 2);
    node.splitText(to);
    node.splitText(from).replaceWith(bold);
  }
}

// 部分版本返回整篇文档，部分渲染器只传当前段。必须按段定位，避免把后面的 f(x) 当作前一段的 x。
const readingSources = new WeakMap();
function renderReadingSection(element, context) {
  for (const table of element.querySelectorAll("table:not(.typora-quote-table *, .cm-table-widget *, .callout *)")) {
    if (table.closest(".markdown-reading-view")) sizeTableColumns(table);
  }
  // :only-child 无法排除图片前后的文本节点，直接用它居中会把行内图标也挤到下一行。
  for (const image of element.querySelectorAll("p > :is(img, .image-embed):only-child")) {
    const standalone = [...image.parentElement.childNodes].every(node => node === image || !node.textContent.trim());
    image.classList.toggle("paperlive-standalone-image", standalone && !image.matches(".link-favicon"));
  }
  const checkStrong = element.textContent.includes("**") || element.querySelector("strong > strong");
  const checkMath = /[([]/.test(element.textContent) || element.querySelector(".math-block");
  if (!checkMath && !checkStrong) return;
  const section = context.getSectionInfo(element);
  if (!section) return;
  const { text, lineStart, lineEnd } = section;
  const parent = element.closest(".markdown-preview-sizer") || element.parentElement || element;
  let cached = readingSources.get(parent);
  if (cached?.text !== text) {
    const lines = text.split(/\r?\n/);
    cached = { text, lines, blocks: indexBlocks(lines) };
    readingSources.set(parent, cached);
  }
  const whole = cached.lines.length > lineEnd - lineStart + 1;
  const source = whole ? cached.lines.slice(lineStart, lineEnd + 1).join("\n") : text;
  if (checkStrong) repairReadingStrong(element, source);
  if (!checkMath) return;
  const blocks = [];
  for (let index = whole ? lineStart : 0; index <= (whole ? lineEnd : cached.lines.length - 1); index++) {
    const block = cached.blocks.get(index);
    if (block) blocks.push({ ...block, raw: cached.lines.slice(index, block.lastIndex + 1).join("\n") });
  }
  const native = blocks.filter(block => block.native);
  const rendered = element.querySelectorAll(".math-block:not(.paperlive-math *)");
  if (native.length === rendered.length) {
    rendered.forEach((math, index) => {
      if (native[index].number) math.dataset.paperliveNumber = native[index].number;
    });
  }
  return renderFormulas(element, source, blocks.filter(block => !block.native));
}

// DOM 遍历会跳过代码、链接和原生公式。原文也需要跳过这些内容，才能数对公式前的普通括号。
function literalCount(before, visible) {
  if (!before.includes(visible)) return 0;
  const plain = before.replace(/(`+)[\s\S]*?\1|!?\[\[[^\n]*?\]\]|!?\[(?:\\.|[^\]\\\n])*\]\((?:\\.|[^()\\\n]|\([^()\n]*\))*\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|<[^<>\n]+>/g, "\0");
  return plain.split(visible).length - 1;
}

// 按原文查找 Markdown 转义后的文本，保持普通括号、链接、代码和已有公式不变。
async function renderFormulas(element, source, blocks = []) {
  // Markdown 转 HTML 后，换行处的引用前缀已不在文本节点里。
  for (const block of blocks) {
    if (block.quoted) source = source.replace(block.raw, () => "\\[\n" + block.tex + "\n\\]");
  }
  const formulas = findMath(source);
  if (!formulas.length) return;
  if (element.matches(".table-cell-wrapper") &&
      (!element.isConnected || element.querySelector(".cm-editor, [contenteditable=true], .paperlive-math"))) return;
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, 4);
  const nodes = [];
  const emphasis = new Map();
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const protectedNode = node.parentElement.closest("pre, code, a, mjx-container, .math, .paperlive-math, .cm-editor, script, style");
    if (protectedNode && element.contains(protectedNode)) {
      text += "\0";
      continue;
    }
    const emphasisTag = node.parentElement.closest("em,strong");
    if (emphasisTag) {
      if (node === emphasisTag.firstChild) emphasis.set(text.length, emphasisTag);
      if (node === emphasisTag.lastChild) emphasis.set(text.length + node.length, emphasisTag);
    }
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  const replacements = [];
  let offset = 0;
  let sourceEnd = 0;
  let blockIndex = 0;
  for (const formula of formulas) {
    const raw = source.slice(formula.from, formula.to);
    if (formula.display && raw.includes("\n") && blocks[blockIndex]?.tex === formula.tex) {
      formula.block = true;
      formula.number = blocks[blockIndex++].number;
    }
    const visible = raw.replace(/\\([!-/:-@[-\x60{-~])/g, "$1");
    // 同一段中，普通 (x) 可能排在数学 \(x\) 之前。
    const before = source.slice(sourceEnd, formula.from);
    let skip = literalCount(before, visible);
    let pos = text.indexOf(visible[0], offset);
    let end;
    const brokenEmphasis = new Set();
    for (; pos >= 0; pos = text.indexOf(visible[0], pos + 1)) {
      end = pos;
      brokenEmphasis.clear();
      let matched = true;
      for (let i = 0; i < visible.length; i++) {
        if (text[end] === visible[i]) {
          end++;
        } else if (formula.block && visible[i] === "\n") {
          // Obsidian 可以把软换行转为不含文本的 br。
          continue;
        } else if (/[*_]/.test(visible[i]) && emphasis.has(end)) {
          // 只在真实的强调标签边界允许缺失标记，例如 w^* 和 b^* 被解析为跨公式的斜体。
          brokenEmphasis.add(emphasis.get(end));
        } else {
          matched = false;
          break;
        }
      }
      if (matched && skip-- <= 0) break;
    }
    if (pos < 0) continue;
    const first = nodes.findLast(entry => entry.start <= pos);
    const last = nodes.findLast(entry => entry.start < end);
    if (!first || !last || first.node.parentElement.closest("p,li,td,th") !==
        last.node.parentElement.closest("p,li,td,th")) continue;
    const range = doc.createRange();
    range.setStart(first.node, pos - first.start);
    range.setEnd(last.node, end - last.start);
    replacements.push({ range, raw, formula, brokenEmphasis });
    offset = end;
    sourceEnd = formula.to;
  }
  // 先完成所有 Range 替换，再移除跨公式的强调标签，避免浏览器移动相邻 Range 的边界。
  const unwrap = new Set();
  for (const { range, raw, formula, brokenEmphasis } of replacements.reverse()) {
    const math = typeset(raw, formula, doc);
    if (formula.block) math.classList.add("paperlive-equation");
    if (formula.number) math.dataset.paperliveNumber = formula.number;
    range.deleteContents();
    range.insertNode(math);
    for (const tag of brokenEmphasis) unwrap.add(tag);
  }
  for (const tag of unwrap) if (element.contains(tag)) tag.replaceWith(...tag.childNodes);
  if (replacements.length) await finishRenderMath();
}

// 实时阅览把 <u> 内的 Markdown 当成普通文本。仅在原生 HTML 预览里补上
// 行内排版。用原生解析器识别转义和嵌套，不解析链接、嵌入或额外的 HTML。
async function renderUnderline(underline, plugin, view) {
  const text = underline.textContent;
  if (!/[*_`]|~~|==/.test(text) || /[<>\[\]$\r\n]|:\/\/|^\s*(?:`{3,}|~{3,})/.test(text)) return;
  const output = underline.ownerDocument.createElement("div");
  await MarkdownRenderer.renderMarkdown(text, output, "", plugin);
  const paragraph = output.querySelector("p:only-child");
  if (!paragraph?.childElementCount || paragraph.querySelector(":not(strong, em, code, del, s, mark)")) return;
  // 渲染期间可能已滚出视口、点入源码或修改了内容。
  if (!view.contentDOM.contains(underline) || underline.childElementCount ||
      underline.textContent !== text || !view.state.field(editorLivePreviewField, false)) return;
  underline.replaceChildren(...paragraph.childNodes);
  view.requestMeasure?.();
}

// 表格、提示块和行内 HTML 都是独立控件，外层编辑器的 Decoration 无法进入其中。
class WidgetPreview {
  constructor(view, plugin) {
    this.view = view;
    this.plugin = plugin;
    this.underlines = new WeakSet();
    this.win = view.dom.ownerDocument.defaultView;
    this.observer = new this.win.MutationObserver(records => {
      if (records.some(record => record.target.closest?.(".cm-table-widget, .callout, .cm-html-embed") ||
          [...record.addedNodes].some(node =>
            node.matches?.(".cm-table-widget, .cm-callout, .callout, .cm-html-embed") ||
            node.querySelector?.(".cm-html-embed u")))) this.schedule();
    });
    this.observer.observe(view.contentDOM, { childList: true, subtree: true });
    // 刚输入过文字时，CodeMirror 可能合并分栏缩放通知。直接观察正文宽度，
    // 在栏宽恢复后及时移除长公式的滚动条。
    if (this.win.ResizeObserver) {
      this.mathResize = new this.win.ResizeObserver(([entry]) => {
        if (entry.contentRect.width === this.mathWidth) return;
        this.mathWidth = entry.contentRect.width;
        if (this.mathWidth && view.state.field(editorLivePreviewField, false)) view.requestMeasure(measureInlineMath);
      });
      this.mathResize.observe(view.contentDOM);
    }
    this.schedule();
  }

  update(update) {
    if (update.docChanged && !this.view.dom.closest(".cm-table-widget, .cm-embed-block, .callout")) {
      const field = this.plugin.previewField;
      const previous = update.startState.field(field, false)?.index;
      const current = update.state.field(field, false)?.index;
      if (current?.notePath && (current.ambiguous.length ||
          (previous?.notePath === current.notePath && previous.ambiguous.length))) {
        this.plugin.lineBreaks.remember(current, this.win);
      }
    }
    if (update.docChanged || update.viewportChanged || update.geometryChanged || update.focusChanged ||
        update.startState.field(editorLivePreviewField, false) !==
        update.state.field(editorLivePreviewField, false)) this.schedule();
  }

  schedule() {
    if (this.frame || !this.view.state.field(editorLivePreviewField, false)) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = null;
      const { view } = this;
      if (!view.state.field(editorLivePreviewField, false)) return;
      for (const underline of view.contentDOM.querySelectorAll(".cm-html-embed u")) {
        // 同一控件可以反复进入编辑态。只缓存本次的文本节点，不缓存整条下划线。
        const source = underline.firstChild;
        if (!source || underline.childElementCount || this.underlines.has(source) ||
            underline.closest("pre, code, .cm-html-embed [contenteditable=true]")) continue;
        this.underlines.add(source);
        void renderUnderline(underline, this.plugin, view)
          .catch(error => console.warn("Paperlive: underline preview failed", error));
      }
      for (const callout of view.contentDOM.querySelectorAll(".callout")) {
        if (callout.querySelector(".cm-editor, .paperlive-math") || !/[([]/.test(callout.textContent)) continue;
        const doc = view.state.doc;
        const first = doc.lineAt(view.posAtDOM(callout, 0));
        if (!/^\s*>\s*\[!/.test(first.text)) continue;
        const content = [first.text];
        for (let number = first.number + 1; number <= doc.lines; number++) {
          const line = doc.line(number).text;
          if (!/^\s*>/.test(line)) break;
          content.push(line);
        }
        void renderFormulas(callout, content.join("\n"))
          .catch(error => console.warn("Paperlive: callout math failed", error));
      }
      // 后台标签中首次渲染的表格宽度为零。切回来后补测一次，已有列宽和编辑中的表格保持原样。
      for (const table of view.contentDOM.querySelectorAll(".typora-quote-table table")) sizeTableColumns(table);
      for (const widget of view.contentDOM.querySelectorAll(".cm-table-widget")) {
        const table = widget.querySelector("table.table-editor");
        if (table) sizeTableColumns(table);
        if (!table || !/[([]/.test(table.textContent)) continue;
        const doc = view.state.doc;
        const header = doc.lineAt(view.posAtDOM(widget, 0)).number;
        if (header >= doc.lines || !/^\s*\|?\s*:?-+/.test(doc.line(header + 1).text)) continue;
        for (const row of table.rows) {
          const number = header + row.rowIndex + (row.rowIndex > 0 ? 1 : 0);
          if (number > doc.lines) break;
          const source = doc.line(number).text;
          if (!source.includes("\\(") && !source.includes("\\[")) continue;
          const cells = source.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/);
          for (const cell of row.cells) {
            const wrapper = cell.querySelector(".table-cell-wrapper");
            if (!wrapper || wrapper.querySelector(".cm-editor, [contenteditable=true], .paperlive-math")) continue;
            const raw = cells[cell.cellIndex];
            if (raw) void renderFormulas(wrapper, raw).catch(error => console.warn("Paperlive: cell preview failed", error));
          }
        }
      }
    });
  }

  destroy() {
    this.observer.disconnect();
    this.mathResize?.disconnect();
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.plugin.lineBreaks.flush();
  }
}

const headingStart = /^ {0,3}#{1,6}[ \t]+/;
const contentsMarker = /^ {0,3}\[toc\][ \t]*$/i;
const contentsJump = StateEffect.define();

// 仅在有独立 [toc] 的笔记里收集正文标题。引用内的标题属于引文，
// 围栏里的井号、YAML 和公式都不能进入目录。行号用于区分重名标题。
function noteContents(lines, sections = codeSections(lines), blocks = indexBlocks(lines, sections)) {
  const headings = [], markers = [];
  for (let i = 0; i < lines.length; i++) {
    const skip = sections.get(i) ?? blocks.get(i);
    if (skip) {
      i = skip.lastIndex;
      continue;
    }
    const line = lines[i];
    if (contentsMarker.test(line)) {
      markers.push(i);
      continue;
    }
    const match = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const title = match[2].replace(/[ \t]+#+$/, "").trim();
    if (title) headings.push({ line: i, level: match[1].length, title });
  }
  return { headings, markers };
}

// 目录只展示标题文字。标题本身的链接不能替代到标题所在行的跳转，也不加载外部资源。
function appendContentsTitle(link, title) {
  const label = title.replace(inlineLink, "$1")
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1")
    .replace(/(\*\*|~~)(\S(?:.*?\S)?)\1/g, "$2");
  let offset = 0;
  for (const match of label.matchAll(/(==|\x60+)(.+?)\1/g)) {
    const span = link.ownerDocument.createElement(match[1] === "==" ? "mark" : "code");
    span.textContent = match[2];
    link.append(label.slice(offset, match.index), span);
    offset = match.index + match[0].length;
  }
  link.append(label.slice(offset));
}

function contentsNav(doc, headings, jump) {
  const nav = doc.createElement("nav");
  nav.className = "paperlive-toc";
  nav.setAttribute("aria-label", "目录");
  for (const heading of headings) {
    const link = doc.createElement("a");
    appendContentsTitle(link, heading.title);
    link.setAttribute("href", "#" + encodeURIComponent(link.textContent));
    link.dataset.level = heading.level;
    link.style.setProperty("--paperlive-toc-level", heading.level - 1);
    link.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      jump(heading, link.textContent);
    });
    nav.append(link);
  }
  return nav;
}

class ContentsWidget extends WidgetType {
  constructor(line, headings) {
    super();
    this.line = line;
    this.headings = headings;
  }

  eq(other) {
    return this.line === other.line && this.headings.length === other.headings.length &&
      this.headings.every((heading, i) => heading.line === other.headings[i].line &&
        heading.level === other.headings[i].level && heading.title === other.headings[i].title);
  }

  toDOM(view) {
    const nav = contentsNav(view.dom.ownerDocument, this.headings, heading => {
      const line = view.state.doc.line(heading.line + 1);
      const anchor = line.from + (headingStart.exec(line.text)?.[0].length ?? 0);
      view.focus();
      view.dispatch({
        selection: { anchor },
        effects: [contentsJump.of(anchor), EditorView.scrollIntoView(anchor, { y: "start" })],
      });
    });
    nav.addEventListener("mousedown", event => event.preventDefault());
    nav.addEventListener("click", event => {
      if (event.target !== nav) return;
      const line = view.state.doc.line(this.line + 1);
      view.dispatch({ selection: { anchor: line.from + line.text.indexOf("[") + 1 }, scrollIntoView: true });
      view.focus();
    });
    return nav;
  }
}

async function renderReadingContents(element, context, plugin) {
  const paragraph = element.matches("p") ? element : element.querySelector(":scope > p:only-child");
  if (!paragraph || paragraph.childElementCount || !contentsMarker.test(paragraph.textContent) ||
      paragraph.closest("blockquote, li, .callout, .cm-editor, table, pre")) return;
  const section = context.getSectionInfo(element);
  if (!section || !section.text.split(/\r?\n/).some(line => contentsMarker.test(line))) return;
  let source = section.text;
  const { app } = plugin;
  // 某些阅读分块只给当前段的原文。目录需要同一篇笔记的其余标题。
  if (section.text.trim().toLowerCase() === "[toc]" && context.sourcePath) {
    const file = app?.vault?.getFileByPath?.(context.sourcePath);
    if (file) source = await app.vault.cachedRead(file);
  }
  const { markers, headings } = noteContents(source.split(/\r?\n/));
  if (!markers.length || !headings.length || paragraph.childElementCount ||
      !contentsMarker.test(paragraph.textContent)) return;
  const nav = contentsNav(element.ownerDocument, headings, (heading, label) => {
    // 阅读视图按需加载远处的段落，直接查 DOM 找不到屏幕外的标题。
    const leaf = app?.workspace?.getLeavesOfType("markdown").find(item => item.view.containerEl.contains(nav));
    if (leaf?.view.file?.path === context.sourcePath && leaf?.view.setEphemeralState) {
      leaf.view.setEphemeralState({ line: heading.line });
    } else {
      void app?.workspace?.openLinkText("#" + label, context.sourcePath);
    }
  });
  paragraph.replaceWith(nav);
}

const blankLine = Decoration.line({ class: "paperlive-gap" });
const hardBreak = Decoration.mark({ class: "paperlive-hard-break" });
const paragraphBoundary = Decoration.mark({});
const softReturn = StateEffect.define({
  map: (position, changes) => changes.mapPos(position, 1, MapMode.TrackAfter) ?? undefined,
});

// 只合并本次编辑实际插入的标记。用户改动标记、换行或引用前缀后立即撤掉合并范围，
// 不根据相邻段落恰好使用相同格式来推断它们以前属于一段。
function mapFormatSplit(range, changes) {
  if (changes.touchesRange(range.from + 1, range.to - 1)) return undefined;
  return { ...range, from: changes.mapPos(range.from, 1), to: changes.mapPos(range.to, -1) };
}
const formatSplit = StateEffect.define({ map: mapFormatSplit });

// 连续换行时，只有首尾两处有格式标记。中间每个换行仍有自己的光标落点。
function splitBoundaries(split) {
  let start = split.from;
  return split.gaps.map((length, i) => {
    const from = start;
    start += length + (i === 0 ? split.close : 0) + (i === split.gaps.length - 1 ? split.open : 0);
    return paragraphBoundary.range(from, start);
  });
}

function keepFormatSplits(transaction, previous, index) {
  if (!index) return;
  const splits = [];
  for (const range of previous?.formatSplits ?? []) {
    const mapped = mapFormatSplit(range, transaction.changes);
    if (mapped) splits.push(mapped);
  }
  for (const effect of transaction.effects) {
    if (effect.is(formatSplit)) splits.push(effect.value);
  }
  if (!splits.length) return;
  index.formatSplits = splits;
  index.boundaries = index.boundaries.update({ add: splits.flatMap(splitBoundaries), sort: true });
}

// 只缩短编辑器原本要删的范围。还有空行时，两侧文字仍需要各自的格式标记。
function joinFormatBreak(transaction, field) {
  const { startState, changes } = transaction;
  const { main, ranges } = startState.selection;
  if (!main.empty || ranges.length !== 1 ||
      !(transaction.isUserEvent("delete.backward") || transaction.isUserEvent("delete.forward"))) return transaction;
  const split = startState.field(field, false)?.index.formatSplits?.find(range =>
    range.gaps.length > 1 && range.from <= main.head && main.head <= range.to);
  if (!split) return transaction;
  let removed, count = 0;
  changes.iterChanges((from, to, start, end) => {
    count++;
    if (start === end) removed = { from, to };
  });
  if (count !== 1 || !removed) return transaction;
  const i = splitBoundaries(split).findIndex(range => range.from === removed.from && range.to === removed.to);
  if (i < 0) return transaction;
  const from = removed.from + (i === 0 ? split.close : 0);
  const gaps = split.gaps.filter((_, index) => index !== i);
  const next = { ...split, gaps, to: split.to - split.gaps[i] };
  return {
    changes: { from, to: from + split.gaps[i] },
    selection: { anchor: i === gaps.length ? next.to : removed.from },
    effects: [...transaction.effects, formatSplit.of(next)],
    scrollIntoView: true,
    userEvent: transaction.isUserEvent("delete.backward") ? "delete.backward" : "delete.forward",
  };
}

// WebKit 将段间留白上的点击放到下一段开头。默认的块控件会忽略鼠标，
// 浏览器有时又把光标留在隐藏的空行，下一次输入就会写错位置。
function gapSelection(view, event, field) {
  if (!event.target.matches?.(".paperlive-paragraph-break, .paperlive-block-space")) return null;
  const { state } = view;
  const index = state.field(field, false)?.index;
  if (!index || view.composing || event.target.parentElement !== view.contentDOM) return null;
  const gap = state.doc.lineAt(view.posAtDOM(event.target));
  if (!index.spacing.has(gap.number)) return null;
  const next = blockNeighbor(state.doc, gap.number, 1, index.spacing);
  if (!next) return null;
  const row = next.number - 1;
  let start = index.textStarts[row] || next.from + index.quotedText[row];
  let initialAnchor = state.selection.main.anchor;
  // 只指定拖选的起点。移动、滚屏、焦点与选区方向仍由 CodeMirror 管理。
  return {
    get(pointer, extend) {
      const anchor = extend ? initialAnchor : start;
      if (pointer.target === event.target) return EditorSelection.single(anchor, start);
      const point = { x: pointer.clientX, y: pointer.clientY };
      const hit = view.posAndSideAtCoords?.(point, false) ?? { pos: view.posAtCoords(point, false) };
      return EditorSelection.create([EditorSelection.range(anchor, hit.pos, hit.assoc)]);
    },
    update(update) {
      if (update.docChanged) {
        start = update.changes.mapPos(start);
        initialAnchor = update.changes.mapPos(initialAnchor);
      }
    },
  };
}

// 两个换行组成一个段落边界。中间行用块控件表示，方向键按可见文本行移动，保留原来的列。
class ParagraphGap extends WidgetType {
  ignoreEvent(event) {
    return event.type !== "mousedown" || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey ||
      !event.target.nextElementSibling?.matches(".cm-line:not(.HyperMD-codeblock, .HyperMD-hr, .HyperMD-task-line)");
  }

  toDOM(view) {
    const gap = view.dom.ownerDocument.createElement("div");
    gap.className = "paperlive-paragraph-break";
    gap.setAttribute("aria-hidden", "true");
    return gap;
  }
}
const paragraphGap = Decoration.replace({ block: true, widget: new ParagraphGap(), paragraphGap: true });

// 长文滚动时，CodeMirror 会用 .cm-gap 代替视口上方的行。记住依赖前一行的间距，
// 避免第一次输入触发重绘时，后面整屏文字一起跳动。
const afterHeading = Decoration.line({ class: "paperlive-after-heading" });
const afterParagraph = Decoration.line({ class: "paperlive-after-paragraph" });
const afterItem = Decoration.line({ class: "paperlive-after-item" });

// 跨块的空行只提供显示间距，不把表格、列表等边界并入退格范围。
class BlockSpace extends ParagraphGap {
  constructor(kind, depth, lists) {
    super();
    this.depth = depth;
    this.lists = lists;
    this.className = "paperlive-block-space paperlive-space-" + kind + (depth ? " paperlive-space-quoted" : "");
  }

  eq(other) { return other.className === this.className && other.depth === this.depth && other.lists === this.lists; }

  toDOM(view) {
    const space = view.dom.ownerDocument.createElement("div");
    space.className = this.className;
    if (this.lists) space.style.setProperty("--paperlive-outer-lists", this.lists);
    if (this.depth > 1) {
      space.classList.add("paperlive-nested-quote");
      space.style.setProperty("--paperlive-quote-depth", String(this.depth));
    }
    space.setAttribute("aria-hidden", "true");
    return space;
  }
}

const listItem = /^\s*(?:[-*+]|\d+[.)])\s+/;
const tableRow = /^\s*\|.*\|\s*$/;
const quoteMarker = /^[ \t]*>[ \t]?(?: {0,3}>[ \t]?)*/;
function quoteDepth(line) {
  const marker = quoteMarker.exec(line);
  return marker ? marker[0].split(">").length - 1 : 0;
}
const blockSpaces = new Map();
function spaceDecoration(kind, depth, lists) {
  const key = depth + "-" + lists + "-" + kind;
  if (!blockSpaces.has(key)) {
    blockSpaces.set(key, Decoration.replace({ block: true, widget: new BlockSpace(kind, depth, lists), reveal: "spacing" }));
  }
  return blockSpaces.get(key);
}

// 仅识别独占一行的结构标签和注释。内容、属性和 Obsidian 提示块仍由宿主解析。
const htmlBoundary = /^ {0,3}(?:<!--.*-->|<summary>.*<\/summary>|<\/?(?:tip|summary)(?:\s[^>]*)?>|<\/(?:table|details|figure|section|aside|div)>|<a)\s*$/i;

function startsBlock(text) {
  return headingStart.test(text) || listItem.test(text) || quoteMarker.test(text) || htmlBoundary.test(text);
}

const imageMarkup = /!(?:\[\[[^\]]+\]\]|\[(?:\\.|[^\[\]\\]|\[[^\[\]]*\])*\]\((?:\\.|[^()\\]|\([^()]*\))+\))/;
const inlineImages = new RegExp(imageMarkup.source, "g");
const singleImage = new RegExp("^(?:[ \\t]*>[ \\t]?)*[ \\t]*" + imageMarkup.source + "[ \\t]*$");
// 一段只有图片时共享一份段间距。四列以上可能是缩进代码，多图仍保留行内排列。
const imageParagraph = new RegExp("^ {0,3}(?:" + imageMarkup.source + "[ \\t]*)+$");

// Markdown 表格最外面的竖线可以省略。此时要找到同一组行的对齐标记，
// 避免将行内代码、公式或普通文本里的竖线当成表格。
function isTableEdge(lines, row, first) {
  if (tableRow.test(lines[row])) return true;
  if (!lines[row].includes("|")) return false;
  let start = row;
  if (!first) {
    while (start > 0 && lines[start - 1].includes("|")) start--;
  }
  const separator = lines[start + 1]?.trim();
  if (!separator?.includes("|")) return false;
  const cells = separator.replace(/^\||\|$/g, "").split("|");
  if (cells.length < 2 || !cells.every(cell => /^:?-{3,}:?$/.test(cell.trim()))) return false;
  const header = lines[start].trim().replace(/^\||\|$/g, "");
  return cellPipes(header).length + 1 === cells.length;
}

function imageEdge(lines, row, first) {
  const text = lines[row];
  if (imageParagraph.test(text) || /^ {0,3}<img\s[^>]*>\s*$/i.test(text)) return true;
  // 有些图片另起两行写链接或居中标签。只控制外侧空白，不解析或执行 HTML。
  if (first) return /^ {0,3}<(?:p|a)(?:\s[^>]*)?>\s*$/i.test(text) && imageParagraph.test(lines[row + 1]);
  return /^ {0,3}<\/(?:p|a)>\s*$/i.test(text) && imageParagraph.test(lines[row - 1]);
}

// 分隔行有一行或两行时，按同一套优先级确定两端块所需的间距。
function outerGap(lines, left, right, { codeEdges, indentedEdges, frontmatterEnd, embedEdges }) {
  const before = lines[left], after = lines[right];
  if (isTableEdge(lines, left, false) || isTableEdge(lines, right, true)) return "table";
  if (isDivider(lines, left, frontmatterEnd) || isDivider(lines, right, frontmatterEnd)) return "rule";
  if (headingStart.test(before) || headingStart.test(after)) return "heading";
  if (codeEdges[left] === -1 || codeEdges[right] === 1 || indentedEdges.has(left) || indentedEdges.has(right)) return "code";
  if (embedEdges.has(left) || embedEdges.has(right) ||
      imageEdge(lines, left, false) || imageEdge(lines, right, true)) return "paragraph";
  if (htmlBoundary.test(before) || htmlBoundary.test(after)) return "paragraph";
  return null;
}

// 标题、列表、引用和相邻正文间的两个空行只产生一次间距。
// 在一串空行中，右侧块取最后一对，左侧块只在空行数为偶数时取第一对。
// 中间仍给每个完整空段留一个光标落点，文末的空行也不收起。
function pairedBlockSpace(lines, index, nextFrom, softReturns, quote, outerLists, edges) {
  const before = lines[index - 1];
  const line = lines[index];
  const next = lines[index + 1];
  const after = lines[index + 2];
  if (softReturns.has(nextFrom + next.length)) return null;
  if (quote) {
    // 只合并同层的两个裸引用符。带空格的「> 」可能是刚回车创建的空段。
    if (!line.endsWith(">") || line !== next || !before.startsWith(line) || !after.startsWith(line)) return null;
    const previous = before.slice(line.length);
    if (previous !== " " && (!previous.trim() || !isBodyLine(previous.trimStart()))) return null;
    return headingStart.test(after.slice(line.length)) ? "heading" : null;
  }
  if (next !== "") return null;
  let kind;
  if (!line) {
    kind = outerGap(lines, index - 1, index + 2, edges);
    if (kind && after.trim()) {
      if ((indentColumns(after) >= 4 && !edges.indentedEdges.has(index + 2)) ||
          (indentColumns(before) >= 4 && !edges.indentedEdges.has(index - 1))) return null;
      return kind;
    }
    if (outerLists.length && listItem.test(before) && listItem.test(after) &&
        indentColumns(after) < outerLists.at(-1) + 4) return "list";
    // 与单个空行一致。列表引用结束后接同级或上一级条目时，保留引用框的外边距。
    if (outerLists.length && !kind && quoteMarker.test(before) && listItem.test(after) &&
        indentColumns(after) < outerLists.at(-1) + 4) return "list-quote";
    if ((listItem.test(after) || quoteMarker.test(after)) && (isBodyLine(before) || quoteMarker.test(before) ||
        (listItem.test(before) && quoteMarker.test(after)))) return "paragraph";
    if (!kind && !startsBlock(before)) return null;
  } else if (!/^ {1,3}$/.test(line) || !before || !isBodyLine(before)) {
    // 粘贴的 Markdown 可能在正文间的分隔行残留空格。缩进代码保留原样。
    return null;
  }
  // 段首 Shift+Enter 新增的空行属于正文。不能让它改变原有分隔行的配对，
  // 否则间距会突然多出一行，光标也会跟着跳两行。
  let end = index + 2;
  let offset = nextFrom + 1;
  while (lines[end] === "" && !softReturns.has(offset)) {
    end++;
    offset++;
  }
  if ((end - index) % 2 || end >= lines.length) return null;
  if (kind === "heading") return kind;
  return isBodyLine(lines[end]) ? kind ?? "paragraph" : null;
}

// 连字符紧跟正文可能是 Setext 标题的下划线。文件开头的 YAML 结束标记也不是分隔线。
function isDivider(lines, index, frontmatterEnd) {
  return index > 0 && index !== frontmatterEnd && /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/.test(lines[index]) &&
    !lines[index - 1].trim();
}

function blockSpace(lines, index, { inCallout, lists, besideListTable, outerLists, edges }) {
  let before = lines[index - 1];
  let after = lines[index + 1];
  if (before == null || after == null) return null;
  const line = lines[index];
  const depth = quoteDepth(line);
  // 普通空行没有列表标记，下一段必须仍在列表内。额外缩进四列的代码保留其原始空行。
  const nextIndent = indentColumns(after);
  const codeIndent = (outerLists.at(-1) ?? 0) + 4;
  const inList = outerLists.length > 0 && !inCallout && (lists > 0 ||
    (before.trim() && after.trim() && indentColumns(before) < codeIndent && nextIndent < codeIndent &&
      (nextIndent >= outerLists[0] || listItem.test(after))));
  let besideEmptyParagraph = false;
  if (depth) {
    if (inCallout || line.replace(quoteMarker, "").trim() ||
        quoteDepth(before) < depth || quoteDepth(after) < depth) return null;
    before = before.replace(quoteMarker, "");
    after = after.replace(quoteMarker, "");
    // 在段首回车时，先遇到空的可编辑段「> 」，再遇到分隔行「>」。
    if (line.endsWith(" ") && !after && lines[index + 1].endsWith(">")) return null;
  } else {
    if (!before.trim() && !after.trim()) return null;
    // 空段里偶尔会残留一两个空格。保留中间一行给光标，两侧仍按相邻块留白。
    if (!before.trim() || !after.trim()) {
      const step = before.trim() ? 1 : -1;
      besideEmptyParagraph = /^ {1,3}$/.test(lines[index + step]) && /^ {0,3}$/.test(lines[index + 2 * step]) &&
        Boolean(lines[index + 3 * step]?.trim());
      if (line && !besideListTable && !inList && !besideEmptyParagraph) return null;
    }
  }
  if (!depth && !inList && !besideListTable) {
    const outer = outerGap(lines, index - 1, index + 1, edges);
    if (outer) return spaceDecoration(outer, depth, lists);
    // 从其他编辑器粘贴的分隔行可能只有空格。按块间距显示，移入时仍能编辑原空格。
    if (besideEmptyParagraph || (line && isBodyLine(before) && isBodyLine(after))) {
      return spaceDecoration("paragraph", depth, lists);
    }
  }
  let kind = "paragraph";
  if (besideListTable) kind = "list-table";
  else if (tableRow.test(before) || tableRow.test(after)) kind = "table";
  // 列表内的标题可以从第四列之后开始。只在父条目允许的缩进内去掉前导空白。
  else if (headingStart.test(inList ? before.trimStart() : before) ||
           headingStart.test(inList ? after.trimStart() : after)) kind = "heading";
  else if (inList) {
    // 列表中引用框的外边距是 1rem，框内段落与列表续段都是 0.5rem。
    kind = !depth && (quoteMarker.test(before) || quoteMarker.test(after)) ? "list-quote" : "list";
  } else if (listItem.test(before) && listItem.test(after)) kind = "list";
  else if (!depth && ![before, after].some(text =>
    listItem.test(text) || quoteMarker.test(text) || /^(?:\\\[|\\\]|\$\$|!\[)/.test(text))) return null;
  return spaceDecoration(kind, depth, lists);
}

function mapBreakPositions(previous, changes) {
  const breaks = new Set();
  for (const position of previous ?? []) {
    const mapped = changes.mapPos(position, 1, MapMode.TrackAfter);
    if (mapped !== null) breaks.add(mapped);
  }
  return breaks;
}

// 连按两次 Shift+Enter 与按一次 Enter 的文件内容相同，不向笔记写隐藏字符。
function mapSoftReturns(previous, transaction) {
  const { changes, startState } = transaction;
  const breaks = mapBreakPositions(previous?.softReturns, changes);
  // 相邻空行如果都能落笔，输入第一个字或按 Shift+Enter 后也要保留原来的换行。
  // 否则扫描新内容时会把上一行当成多余的段间距，文字和光标一起上跳一行。
  if (previous) changes.iterChangedRanges((from, to, newFrom, newTo) => {
    if (from !== to || newFrom === newTo) return;
    const line = startState.doc.lineAt(from);
    if (line.length || !previous.body[line.number - 1] || previous.spacing.has(line.number)) return;
    for (const neighbor of [line.number - 1, line.number + 1]) {
      if (!previous.body[neighbor - 1] || previous.spacing.has(neighbor) || startState.doc.line(neighbor).length) continue;
      breaks.add(neighbor < line.number ? newFrom - 1 : newTo);
    }
  });
  for (const effect of transaction.effects) {
    if (effect.is(softReturn) && effect.value < transaction.newDoc.length &&
        transaction.newDoc.lineAt(effect.value).to === effect.value) breaks.add(effect.value);
  }
  return breaks;
}

// 历史记录只还原文字，另行恢复换行的种类和分段时成对插入的标记。
function restoreBreaks(transaction, field) {
  const effects = [];
  const previous = transaction.startState.field(field, false)?.index;
  if (!transaction.docChanged || !previous) return effects;
  for (const range of previous.formatSplits ?? []) {
    if (!mapFormatSplit(range, transaction.changes)) effects.push(formatSplit.of(range));
  }
  for (const position of previous.softReturns) {
    if (transaction.changes.mapPos(position, 1, MapMode.TrackAfter) === null) {
      effects.push(softReturn.of(position));
    }
  }
  return effects;
}

// 只比较本库内的路径和文本是否仍匹配，不把路径或笔记内容存入缓存。
function layoutFingerprint(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return text.length + "-" + (hash >>> 0);
}

const breakCacheKey = "paperlive:soft-returns:1";
const maxCachedFiles = 64;
const maxCachedBreaks = 512;

class SoftReturnCache {
  constructor(app) {
    this.app = app;
    this.entries = new Map();
    try {
      const saved = app?.loadLocalStorage?.(breakCacheKey);
      if (!Array.isArray(saved)) return;
      for (const entry of saved.slice(-maxCachedFiles)) {
        if (!Array.isArray(entry) || entry.length !== 3) continue;
        const [key, signature, positions] = entry;
        if (typeof key === "string" && /^\d+-\d+$/.test(key) &&
            typeof signature === "string" && /^\d+-\d+$/.test(signature) &&
            Array.isArray(positions) && positions.length <= maxCachedBreaks &&
            positions.every(pos => Number.isSafeInteger(pos) && pos >= 0)) {
          this.entries.set(key, { signature, positions });
        }
      }
    } catch {
      // 无法访问本机存储时，仍可在当前会话中换行、撤销和重做。
      this.app = null;
    }
  }

  restore(path, doc) {
    const entry = path && this.entries.get(layoutFingerprint(path));
    if (!entry || entry.signature !== layoutFingerprint(doc.toString())) return new Set();
    return new Set(entry.positions.filter(pos => pos < doc.length && doc.lineAt(pos).to === pos));
  }

  remember(index, win) {
    const key = layoutFingerprint(index.notePath);
    this.entries.delete(key);
    if (index.ambiguous.length && index.ambiguous.length <= maxCachedBreaks) {
      this.entries.set(key, { signature: index.breakSignature, positions: index.ambiguous });
      if (this.entries.size > maxCachedFiles) this.entries.delete(this.entries.keys().next().value);
    }
    if (!this.app?.saveLocalStorage) return;
    if (this.timer) this.timer.win.clearTimeout(this.timer.id);
    this.timer = { win, id: win.setTimeout(() => this.flush(), 500) };
  }

  flush() {
    if (!this.timer) return;
    this.timer.win.clearTimeout(this.timer.id);
    this.timer = null;
    try {
      this.app?.saveLocalStorage?.(breakCacheKey, Array.from(this.entries,
        ([key, entry]) => [key, entry.signature, entry.positions]));
    } catch {
      this.app = null;
    }
  }
}

const leadingUnderline = /^<u>[^<>]+<\/u>/i;
const leadingInlineTag = /^<(u|s|del|em)>[^<>]+<\/\1>/i;

// 下划线在每个新段内独立闭合。左右键及退格一起跨过一对相邻的结束和起始标签。
function textBoundary(before, after, from, to) {
  if (before.endsWith("</u>") && leadingUnderline.exec(before)?.[0] === before &&
      after.startsWith("<u>") && leadingUnderline.test(after)) {
    return paragraphBoundary.range(from - 4, to + 3);
  }
  return paragraphBoundary.range(from, to);
}

// 在行内的「 + 」或「 - 」之前回车，后半句会被 Markdown 识别为列表。
// 仍让刚插入的两个换行可以一次退回。已有列表和再次编辑后的条目沿用原生行为。
function keepSplitBoundary(transaction, previous, index) {
  if (!previous || !index || (!transaction.isUserEvent("input") && !transaction.isUserEvent("redo"))) return;
  const { newDoc, newSelection, startState } = transaction;
  const { head, empty } = newSelection.main;
  if (!empty || newSelection.ranges.length !== 1 || head < 2) return;
  const line = newDoc.lineAt(head);
  if (line.from !== head || !index.spacing.has(line.number - 1) || !listItem.test(line.text)) return;
  transaction.changes.iterChanges((from, to, start, end, inserted) => {
    if (end !== head || inserted.length !== 2 || inserted.lines !== 3) return;
    const origin = startState.doc.lineAt(from);
    if (previous.body[origin.number - 1] && from > origin.from && to < origin.to) {
      index.boundaries = index.boundaries.update({ add: [paragraphBoundary.range(start, end)] });
    }
  });
}

// 双链的别名分隔符不属于表格。只放行能确定是行内格式的 HTML。
function isBodyLine(line, allowIndent = false) {
  if (!line) return true;
  // 从中英文间的空格前分段时，下一段也可能从数字、括号或运算符开始。
  // 只在判断语法时跳过顶层缩进，保留原文。标签属性、列表续行和缩进代码仍交给宿主。
  if (allowIndent && /^[ \u00a0]{1,3}(?=\S)(?![\w:-]+\s*=\s*["'{])/.test(line)) line = line.trimStart();
  if (/^(?:\s|>|#{1,6}(?:\s|$)|[-+*](?:\s|$)|\d+[.)](?:\s|$)|\$\$|\\\[|\\\]|!\[|\[.+?\]:)/.test(line)) return false;
  if (line.startsWith("<") && !leadingInlineTag.test(line)) return false;
  if (line.includes("|")) {
    // 模型特殊标记和单独一行的转义公式中也有竖线。这里只判定段落，不改变转义含义。
    if (/^\\\\\(.+\\\\\)\s*$/.test(line)) return true;
    if (cellPipes(line.replace(linkLiterals, "").replace(/<\|[\w.-]+\|>/g, "")).length) return false;
  }
  return !/^(?:[-=_*]\s*){3,}$/.test(line);
}

// 在已有完整表头的行尾按 Enter 建表。普通表格直接交给原生编辑器，
// 嵌套表格把外层光标放到表外，避免 CodeMirror 立刻将新表格展开为源码。
function createTable(view, line, header) {
  const { prefix, columns, nested } = header;
  const divider = "\n" + prefix + "|" + " --- |".repeat(columns);
  let insert = divider + "\n" + prefix + "|" + "   |".repeat(columns);
  let anchor = line.to + divider.length + prefix.length + 3;
  let pending;
  if (nested) {
    const atEnd = line.to === view.state.doc.length;
    if (atEnd) insert += "\n";
    anchor = line.to + insert.length + Number(!atEnd);
    pending = { start: line.from, index: columns };
    nextCell.set(view, pending);
  }
  view.dispatch({
    changes: { from: line.to, insert }, selection: { anchor },
    effects: nested ? EditorView.scrollIntoView(line.from) : [],
    scrollIntoView: !nested, userEvent: "input.table",
  });
  if (pending) pending.doc = view.state.doc;
  return true;
}

// 行末的两个空格只在同段有下文时表示强制换行。列表换项、空引用、
// 标题和表格行末的空格不产生箭头。围栏、公式及提示块由外层索引跳过。
function hasHardBreak(line, next, depth) {
  if (!next || !line.endsWith("  ") || quoteDepth(next) !== depth) return false;
  const before = line.replace(quoteMarker, "").replace(listItem, "").trim();
  const after = next.replace(quoteMarker, "").trimStart();
  return before && after && isBodyLine(before) && isBodyLine(after) &&
    !/^(?:\x60{3}|~{3}|=+\s*$)/.test(after);
}

function nextListMarker(item) {
  if (!item) return "";
  if (item.task) return item.lead + "[ ] ";
  if (item.ordinal == null) return item.lead;
  return item.lead.replace(/\d+/, digits => String(item.ordinal + 1).padStart(digits.length, "0"));
}

// 普通分段会中断 Markdown 强调，代码里的单换行也会被解析为空格。
// 只在按键所在行检查完整的标记对。双链、链接目标和公式不参与强调配对。
function splitFormatting(text, from, to) {
  if (!/[*_\x60]|==|~~|<(?:u|del|s|em)>/i.test(text)) return null;
  let code = "", protectedRange = false;
  const mask = (raw, at) => {
    if (from < at + raw.length && to > at) protectedRange = true;
    return ".".repeat(raw.length);
  };
  const visible = text.replace(inlineImages, mask).replace(linkLiterals, (raw, ticks, at) => {
    if (!ticks) return mask(raw, at);
    if (from < at + raw.length && to > at) {
      if (ticks.length > 2 || from <= at + ticks.length || to >= at + raw.length - ticks.length ||
          text[from - 1] === "\x60" || text[to] === "\x60") protectedRange = true;
      else code = ticks;
    }
    return ".".repeat(raw.length);
  }).replace(inlineLink, (raw, label, at) => mask(raw, at));
  if (protectedRange) return null;
  const stack = [], pairs = [];
  const strong = cjkStrongPairs(text);
  const emphasis = !/[\s\\*_~=]/.test(visible[from - 1]) && !/[\s*_~=]/.test(visible[to]);
  for (const match of visible.matchAll(/(?<![\\*])\*+|(?<![\\_])_+|(?<![\\=])==(?!=)|(?<![\\~])~~(?!~)|(?<!\\)<\/?(?:u|del|s|em)>/gi)) {
    const marker = match[0], at = match.index;
    const tag = marker.startsWith("<");
    let canOpen = tag && marker[1] !== "/", canClose = tag && marker[1] === "/";
    if (!tag) {
      if (!emphasis || marker.length > 3) continue;
      // 按 CommonMark 的左右边界判断开闭，避免把标识符里的下划线当成斜体。
      const before = visible[at - 1] ?? " ", after = visible[at + marker.length] ?? " ";
      const prevPunct = /[\p{P}\p{S}]/u.test(before), nextPunct = /[\p{P}\p{S}]/u.test(after);
      const prevSpace = /\s/.test(before), nextSpace = /\s/.test(after);
      const left = !nextSpace && (!nextPunct || prevSpace || prevPunct);
      const right = !prevSpace && (!prevPunct || nextSpace || nextPunct);
      canOpen = left && (marker[0] !== "_" || !right || prevPunct);
      canClose = right && (marker[0] !== "_" || !left || nextPunct);
      // Obsidian 和 Typora 都接受紧跟中文的 ==**。这里的星号是高亮内的粗体，
      // 不能按普通标点判定高亮已经结束。
      if (marker === "==") {
        if (visible.startsWith("**", at + 2)) canOpen = true;
        if (at >= 2 && visible.slice(at - 2, at) === "**") canClose = true;
      }
      if (marker === "**" && strong.length) {
        const pair = strong.find(range => range.from === at || range.to === at + 2);
        if (pair) {
          canOpen = pair.from === at;
          canClose = !canOpen;
        }
      }
    }
    // 文件名通配符等未配对的星号属于文字，不能挡住外层斜体的结束标记。
    const opening = tag ? marker.replace("/", "").toLowerCase() : marker;
    const matchAt = canClose ? stack.findLastIndex(entry => entry.marker.toLowerCase() === opening) : -1;
    if (matchAt >= 0) {
      const open = stack[matchAt];
      stack.length = matchAt;
      if (open.start < from && to < at) pairs.push({ open: open.marker, close: marker });
    } else if (canOpen) {
      stack.push({ marker, start: at + marker.length });
    }
  }
  if (!pairs.length && !code) return null;
  const close = code + pairs.map(pair => pair.close).join("");
  const open = pairs.reverse().map(pair => pair.open).join("") + code;
  // 同一标记嵌套时，四个连续星号可能变成分隔线或纯文本。只记录换行和列表前缀，
  // 仍允许一次退格回到原文，不替用户改写已存在的强调标记。
  if (/\*{4}|_{4}|={4}|~{4}/.test(open)) return { close: "", open: "" };
  return { close, open };
}

function handleReturn(event, view, field) {
  if (event.key !== "Enter" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
      event.isComposing || event.keyCode === 229 || view.composing) return false;
  const { state, contentDOM } = view;
  const index = state.field(field, false)?.index;
  if (!index || state.readOnly || !state.facet(EditorView.editable) || state.selection.ranges.length !== 1) return false;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  if (event.target.closest(".cm-content") !== contentDOM || view.dom.closest(".cm-table-widget, .cm-embed-block, .callout") ||
      contentDOM.ownerDocument.querySelector(".suggestion-container, .cm-tooltip-autocomplete")) return false;
  const header = index.headers.get(line.number);
  if (header && from === to && from === line.to && !event.shiftKey) return createTable(view, line, header);
  const quoted = index.quotedItems.get(line.number);
  const item = quoted ?? index.listRows.get(line.number);
  // 普通条目的回车由宿主续写、退层和重排编号。只接管段内换行及续行上的按键。
  if (!quoted && item?.marker && (!event.shiftKey || item.empty)) return false;
  const prefixLength = quoted ? quoteMarker.exec(line.text)[0].length : index.quotedText[line.number - 1];
  const start = line.from + prefixLength + (item?.width ?? 0);
  // 刚被拆开的模型特殊标记可能只剩下半边，竖线不再能通过普通段落的检查。
  const previous = from === to && index.formatSplits?.find(split =>
    split.to === from && from === start + split.open);
  if (to > line.to || from < start || (!item && !previous && !prefixLength && !index.body[line.number - 1])) return false;

  const prefix = line.text.slice(0, prefixLength);
  let replaceFrom = from, replaceTo = to, insert;
  if (item) {
    if (event.shiftKey) {
      // 紧跟在 > 后的一个空格由引用语法占用，不计入列表缩进。
      const lead = item.task ? item.lead : line.text.slice(prefixLength, prefixLength + item.width);
      const padding = lead.replace(/[^\t ]/g, " ");
      insert = "\n" + prefix + (prefix.endsWith(">") ? " " : "") + padding;
    } else if (item.empty && item.marker) {
      // 空条目按回车只退一层，保留外面的引用。
      replaceFrom = line.from + prefixLength;
      insert = nextListMarker(item.parent);
    } else if (!quoted && item.empty) {
      // 刚按过 Shift+Enter 又按 Enter，原地把空续行改成下一项。
      replaceFrom = line.from;
      insert = nextListMarker(item);
    } else {
      insert = "\n" + prefix + nextListMarker(item);
    }
  } else {
    // 段落之间另加一个只有 > 的分隔行。前缀本身始终可以编辑。
    if (prefix && !event.shiftKey && line.text.length === prefixLength) return false;
    const quote = prefix.trimEnd();
    const nextLine = quote ? "\n" + quote + " " : "\n";
    insert = event.shiftKey ? nextLine : "\n" + quote + nextLine;
  }
  const effects = [];
  if (previous) {
    // 在自动补上的起始标记之前继续换行，避免空行留下孤立的星号或反引号。
    replaceFrom = replaceTo = from - previous.open;
    effects.push(formatSplit.of({ ...previous, to: from + insert.length, gaps: [...previous.gaps, insert.length] }));
  } else {
    const content = line.text.slice(start - line.from);
    const format = splitFormatting(content, from - start, to - start);
    // 拆开引用条目的普通正文时，也要能一次退回自动生成的圆点或编号。
    if (format || (item && from > start && to < line.to)) {
      const gap = insert.length;
      const { close = "", open = "" } = format ?? {};
      insert = close + insert + open;
      effects.push(formatSplit.of({
        from, to: from + insert.length, close: close.length, open: open.length, gaps: [gap],
      }));
    }
  }
  if (event.shiftKey) {
    effects.push(softReturn.of(replaceFrom + insert.indexOf("\n")));
  } else if (!item && from === start && line.number > 1 && !index.spacing.has(line.number - 1)) {
    // 在原有单换行后分段，三个换行中只有后两个属于新段落。
    // 若从前往后直接配对，上一行的光标落点会被吞掉，退格也只会删掉一个换行。
    effects.push(softReturn.of(line.from - 1));
  }
  // 行尾分段后，原来的单换行仍在光标后。保留它的落点，避免三个连续换行
  // 被当成粘贴的双空行一起收起。原本已经是段间距的空行保持原样。
  if (!event.shiftKey && !item && !prefix && to === line.to && line.number < state.doc.lines &&
      !index.spacing.has(line.number + 1)) {
    effects.push(softReturn.of(from + insert.length));
  }
  view.dispatch({
    changes: { from: replaceFrom, to: replaceTo, insert },
    selection: { anchor: replaceFrom + insert.length + (previous?.open ?? 0) },
    effects,
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

const headingMarker = Decoration.replace({ reveal: "marker" });
const imageLine = Decoration.line({ class: "paperlive-image-line" });

// 说明跨行时，编辑器可能将第二行当成普通段落。仅预览能解析到库内附件的独立图片。
function multilineImage(doc, index, app, notePath) {
  const first = doc.line(index + 1);
  if (!notePath || !app || !/^ {0,3}!\[(?!\[)/.test(first.text) || first.text.includes("](")) return null;
  for (let next = first.number + 1; next <= doc.lines; next++) {
    const last = doc.line(next);
    if (!last.text.trim() || last.text.includes("![") || /^\s*(?:`{3,}|~{3,})/.test(last.text)) return null;
    if (!last.text.includes("](")) continue;
    const raw = doc.sliceString(first.from, last.to);
    const flat = raw.replace(/[ \t]*\n[ \t]*/g, " ").trim();
    if (!singleImage.test(flat)) return null;
    const divider = flat.indexOf("](");
    let path = flat.slice(divider + 2, -1).replace(/^<(.+)>$/, "$1").replace(/\\([()])/g, "$1");
    try { path = decodeURIComponent(path); } catch { return null; }
    if (/^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(path) || !/\.(?:png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(path)) return null;
    const file = app.metadataCache.getFirstLinkpathDest(path, notePath);
    if (!file?.extension) return null;
    const src = app.vault.getResourcePath(file);
    const [, alt, width, height] = /^(.*?)(?:\|(\d+)(?:x(\d+))?)?$/.exec(flat.slice(2, divider));
    return { from: first.from, to: last.to, next, src, raw, alt, width, height };
  }
  return null;
}

class MultilineImageWidget extends WidgetType {
  constructor(image) {
    super();
    this.image = image;
  }

  eq(other) {
    const { raw, from, src } = this.image;
    return raw === other.image.raw && from === other.image.from && src === other.image.src;
  }

  toDOM(view) {
    const { src, alt, width, height, raw, from } = this.image;
    const container = view.dom.ownerDocument.createElement("div");
    container.className = "paperlive-local-image";
    const img = view.dom.ownerDocument.createElement("img");
    img.alt = alt;
    if (width) img.width = Number(width);
    if (height) img.height = Number(height);
    img.addEventListener("load", () => view.requestMeasure(), { once: true });
    img.addEventListener("error", () => {
      container.textContent = raw;
      view.requestMeasure();
    }, { once: true });
    container.addEventListener("mousedown", event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: from + raw.indexOf("![") + 2 } });
      view.focus();
    });
    container.append(img);
    img.src = src;
    return container;
  }
}

// 同层同类列表从首项编号递增。下一个列表换用不同分隔符时重新起算。
function listNumber(label, previous) {
  const delimiter = label.at(-1);
  const ordinal = previous?.delimiter === delimiter ? previous.ordinal + 1 : Number(label.slice(0, -1));
  return { delimiter, ordinal };
}

// 插入条目后只更新显示，保留其他行的原始编号和缩进。
class ListOrdinal extends WidgetType {
  constructor(label, quoted) {
    super();
    this.label = label;
    this.quoted = quoted;
  }

  eq(other) { return this.label === other.label && this.quoted === other.quoted; }

  toDOM(view) {
    const span = view.dom.ownerDocument.createElement("span");
    span.className = this.quoted ? "paperlive-quote-number" : "paperlive-list-ordinal";
    span.textContent = this.label;
    // Outliner 会把折叠的光标吸附到正文。单击时只选中原数字，保留分隔符和输入空格。
    span.addEventListener("mousedown", event => {
      if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      const anchor = view.posAtDOM(span, 0);
      const digits = /^\d+/.exec(view.state.sliceDoc(anchor, anchor + 10));
      if (!digits) return;
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor, head: anchor + digits[0].length } });
      view.focus();
    });
    return span;
  }

  ignoreEvent() { return false; }
}

// Tab 从整行的制表位算起。比如「> 」已占两列，紧跟的 Tab 只跨两列。
// 缩进层级比较显示列数，编辑、光标和装饰仍按源字符串的偏移量计算。
function quoteIndentWidth(prefix, lead) {
  if (!lead.includes("\t")) return lead.length;
  const start = indentColumns(prefix.replace(/>/g, " "));
  return indentColumns(lead.replace(/\S/g, " "), start) - start;
}

// 子项从父项正文所在的列开始。一个多余空格未必表示嵌套，编号和圆点所需的列数也不同。
function quotedItem(content, columns, soft, prefix) {
  if (!content.trim()) {
    const current = columns.at(-1);
    if (!soft || !current) return null;
    const padding = quoteIndentWidth(prefix, content);
    if (padding < current.bodyColumn || padding > current.bodyColumn + 3) return null;
    return { ...current, width: content.length, marker: null, empty: true };
  }
  if (/^(?:[ \t]*[-*_]){3,}[ \t]*$/.test(content)) {
    columns.length = 0;
    return null;
  }
  const spaces = content.match(/^[ \t]*/)[0];
  const indent = spaces.length;
  const column = quoteIndentWidth(prefix, spaces);
  let previous;
  while (columns.length && column < columns.at(-1).bodyColumn) previous = columns.pop();
  const parent = columns.at(-1);
  if (column - (parent?.bodyColumn ?? 0) > 3) return null;
  const match = quotedListPattern.exec(content);
  if (match) {
    const item = {
      level: columns.length + 1, width: match[0].length, indent, size: match[2].length,
      bodyColumn: quoteIndentWidth(prefix, match[0]) + (match[3] ? 0 : 1),
      lead: match[0], parent, empty: match[0].length === content.length,
      marker: match[2].length > 1 ? quotedNumber : quotedListMarker,
    };
    if (item.marker === quotedNumber) {
      Object.assign(item, listNumber(match[2], previous));
      const label = item.ordinal + item.delimiter;
      if (label !== match[2]) item.label = label;
    }
    columns.push(item);
    return item;
  }
  // 续段常会按四列对齐，超过标记宽度的空格也属于行首缩进。
  return parent ? { ...parent, width: indent, marker: null, empty: false } : null;
}

function decorateQuote(decorations, from, prefix, depth, item, repair, lists) {
  // 单层引用也把缩进放在整行上。仅给开头的 > 留宽，会让折行后的正文退回左边框。
  const classes = ["paperlive-nested-quote"];
  const styles = ["--paperlive-quote-depth:" + depth];
  const start = from + prefix.length;
  if (repair) classes.push("HyperMD-quote", "paperlive-recovered-quote");
  if (lists) {
    classes.push("paperlive-list-quote");
    styles.push("--paperlive-outer-lists:" + lists);
  }
  decorations.push(nestedQuotePrefix.range(from, start));
  if (item) {
    const padding = item.empty ? hiddenPadding : listPadding;
    // 引用不重置圆点形状的层级。缩进已另计外层列表，不能再加一次。
    classes.push("paperlive-quote-item", "paperlive-quote-level-" + Math.min(lists + item.level, 3));
    styles.push("--paperlive-list-depth:" + item.level);
    if (item.marker) {
      // HyperMD 会把引用缩进和列表标记切成多个 span。只有标记本身参与绘制，否则会出现两个圆点。
      const markerStart = start + item.indent;
      const markerEnd = markerStart + item.size;
      if (item.indent) decorations.push(listPadding.range(start, markerStart));
      decorations.push(item.marker.range(markerStart, markerEnd));
      if (item.label) {
        decorations.push(Decoration.replace({
          widget: new ListOrdinal(item.label, true), reveal: "ordinal",
        }).range(markerStart, markerEnd));
      }
      if (markerEnd < start + item.width) decorations.push(padding.range(markerEnd, start + item.width));
    } else {
      // 续行完全依靠行内边距缩进，避免把空格计入引用标记的宽度。
      classes.push("paperlive-quote-continuation");
      decorations.push(padding.range(start, start + item.width));
    }
  }
  decorations.push(Decoration.line({
    class: classes.join(" "), attributes: { style: styles.join(";") },
  }).range(from));
}

// 部分版本的 HyperMD 把下划线内代码的泛型参数当成未闭合的 HTML 标签，
// 此后的引用行都会丢失 Markdown 样式。只补齐到该引用末尾，代码和标签都不作为 HTML 执行。
const inlineCode = /(?<![\\`])`([^`]+)`(?!`)/g;
const inlineFormats = [
  [/<u>(.+?)<\/u>/gi, 3, 4, "paperlive-underline"],
  [/(?<![\\*])\*\*(\S(?:.*?\S)?)\*\*(?!\*)/g, 2, 2, "cm-strong"],
  [/(?<![\\=])==(\S(?:.*?\S)?)==(?![=])/g, 2, 2, "cm-highlight"],
];

// 反引号收起后，CodeMirror 会在代码和标点之间插入定位光标的图片。
// 保留这些图片和原生代码边框。外层禁止在末字和标点之间断行，内层恢复长代码的折行。
const codePunctuation = Decoration.mark({ class: "paperlive-code-punctuation" });
const codeBody = Decoration.mark({ class: "paperlive-code-body" });
function keepCodePunctuation(decorations, outer, line, from) {
  for (const code of line.matchAll(inlineCode)) {
    const end = code.index + code[0].length;
    if (!/[，。、；：！？）】》」』]/.test(line[end])) continue;
    const start = from + code.index;
    const last = findClusterBreak(code[1], code[1].length, false);
    outer.push(codePunctuation.range(start, from + end + 1));
    if (last) decorations.push(codeBody.range(start + 1, start + 1 + last));
  }
}

function hasUnderlinedGeneric(content) {
  if (!content.includes("`") || !/<u>/i.test(content)) return false;
  for (const underline of content.matchAll(/<u>(.+?)<\/u>/gi)) {
    for (const code of underline[1].matchAll(inlineCode)) {
      if (/<[A-Za-z][^<>]*>/.test(code[1])) return true;
    }
  }
  return false;
}

function restoreQuoteFormatting(decorations, outer, from, content) {
  const spans = [];
  function mark(match, left, right, className) {
    const start = from + match.index;
    const end = start + match[0].length;
    decorations.push(headingMarker.range(start, start + left));
    // 把整段代码包在宿主拆分的尖括号和标签之外，避免每个词各有一圈边框。
    outer.push(Decoration.mark({ class: className }).range(start + left, end - right));
    decorations.push(headingMarker.range(end - right, end));
  }
  for (const code of content.matchAll(inlineCode)) {
    mark(code, 1, 1, "cm-inline-code");
    spans.push([code.index, code.index + code[0].length]);
  }
  for (const [pattern, left, right, className] of inlineFormats) {
    for (const match of content.matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (spans.some(([codeStart, codeEnd]) =>
        (match.index >= codeStart && match.index < codeEnd) || (end > codeStart && end <= codeEnd))) continue;
      mark(match, left, right, className);
    }
  }
}

// 只续写紧邻条目正文的同层文字。独立段落、自定义任务状态和代码仍交给宿主。
// 源码中列表标记的宽度与编辑器中实际绘制的缩进无关。
function listTextRow(line, marker, level, previous, beforeSoft, afterSoft, number) {
  if (marker) {
    const [lead, label] = marker;
    // 勾选框占据源码中的四个字符，但不计入 Markdown 缩进。补成六个空格会把续文变成代码。
    const task = label.length === 1 && /^\[[ xX]\] /.test(line.slice(lead.length));
    const width = lead.length + (task ? 4 : 0);
    const content = line.slice(width);
    if ((!content && !task && !afterSoft) || !isBodyLine(content) || /^(?:\[[^\]]?\](?:\s|$)|\x60{3}|~{3})/.test(content) ||
        /[ \t]{5}$/.test(lead) || label.length > 10) return null;
    const row = { lead, marker: label, level, width, task };
    if (task && !content) row.empty = true;
    if (number) row.ordinal = number.ordinal;
    return row;
  }
  if (!previous || previous.level !== level) return null;
  const indent = /^[ \t]*/.exec(line)[0];
  const content = line.slice(indent.length);
  if (!indent || (!content && !beforeSoft) || !isBodyLine(content) ||
      indentColumns(line) < indentColumns(previous.lead.replace(/\S/g, " "))) return null;
  // 在词间空格前换行时，光标在新缩进与原有空格之间。把空格也收起会让浏览器
  // 的组合输入从光标后一个字符开始。只隐藏本次实际插入的缩进。
  const padding = previous.task ? previous.lead.length : previous.width;
  const width = beforeSoft ? Math.min(padding, indent.length) : indent.length;
  return { ...previous, width, marker: null, empty: !content };
}

// 在文档变化时建立一次索引。光标移动只需恢复选区内的源码，不重新扫描长笔记。
function indexDocument(doc, plugin, notePath, softReturns, previousPairs) {
  const decorations = [];
  const outer = [];
  const boundaries = [];
  const text = doc.toString();
  const lines = text.split("\n");
  const body = new Uint8Array(lines.length);
  const textStarts = new Uint32Array(lines.length);
  const quotedText = new Uint32Array(lines.length);
  const quotedItems = new Map();
  const listRows = new Map();
  const linkLines = new Set();
  const spacing = new Set();
  const paragraphPairs = new Set();
  const ambiguous = new Set();
  const headers = new Map();
  const fences = new Map();
  // 只索引插件折叠的两个边界。块内方向键、普通围栏和提示块仍交给编辑器。
  function addFences(firstIndex, block) {
    const prefix = quotePrefix(block.depth, block.indent);
    fences.set(firstIndex + 1, { step: 1, prefix });
    fences.set(block.lastIndex + 1, { step: -1, prefix });
  }
  const sections = codeSections(lines);
  // 与正文不同，围栏旁的 Markdown 空行只提供块间距。保留块内空行的光标落点。
  const codeEdges = new Int8Array(lines.length);
  // 列表内的围栏、图表和跨行图片只提供外部间距，不能按普通代码行跳转。
  const embedEdges = new Set();
  // 单行缩进代码同时是首尾行，本身可编辑，不能像围栏一样跳过。
  const indentedEdges = new Set();
  for (const [first, section] of sections) {
    if (section.indented) {
      indentedEdges.add(first);
      indentedEdges.add(section.lastIndex);
    }
    if (!section.ordinary) {
      if (section.fenced) {
        embedEdges.add(first);
        embedEdges.add(section.lastIndex);
      }
      continue;
    }
    codeEdges[first] = 1;
    codeEdges[section.lastIndex] = -1;
  }
  const edges = { frontmatterEnd: sections.get(0)?.lastIndex, codeEdges, indentedEdges, embedEdges };
  const blocks = indexBlocks(lines, sections);
  if (/^ {0,3}\[toc\][ \t]*$/im.test(text)) {
    const { headings, markers } = noteContents(lines, sections, blocks);
    if (headings.length) for (const number of markers) {
      const line = doc.line(number + 1);
      decorations.push(Decoration.replace({
        block: true, reveal: "contents", widget: new ContentsWidget(number, headings),
      }).range(line.from, line.to));
    }
  }
  const formulas = findMath(text, sections);
  let formulaIndex = 0;
  let calloutDepth = 0;
  let repairQuote = false;
  const listColumns = [];
  const outerLists = [];
  const numbers = [];
  // 和主题的相邻行选择器一致。只在前一行实际离开 DOM 时使用这些标记。
  function spaceAtViewportEdge(index, marker, quote, item) {
    const before = lines[index - 1];
    if (!before?.trim() || !lines[index].trim()) return null;
    if (headingStart.test(before) || headingStart.test(lines[index])) return afterHeading;
    if (quote) {
      if (!quoteMarker.test(before)) return afterParagraph;
      if (quotedHeadingPattern.test(before.replace(quoteMarker, ""))) return afterHeading;
      return item?.marker && quotedItems.has(index) ? afterItem : null;
    }
    if (!marker) return null;
    const previous = listRows.get(index);
    const label = previous?.marker ?? listItem.exec(before)?.[0].trim();
    if (!label && !previous) return outerLists.length === 1 ? afterParagraph : null;
    // 顶层列表切换有序和无序标记时另起一段。子项与续行保持条目间距。
    const topLevel = previous ? previous.level === 1 : indentColumns(before) === 0;
    if (label && topLevel && outerLists.length === 1 && (label.length === 1) !== (marker[1].length === 1)) {
      return afterParagraph;
    }
    return afterItem;
  }

  // Obsidian 会把缩进四列以上的列表表格显示为源码。仅接管属于列表正文的表格，
  // 不接管顶层表格、独立缩进代码或列表正文中再多缩进四列的代码示例。
  function listTableAt(index) {
    if (!outerLists.length || !tableRow.test(lines[index])) return null;
    const indent = indentColumns(lines[index]);
    if (indent < 4) return null;
    let levels = outerLists.length;
    while (levels && indent < outerLists[levels - 1]) levels--;
    if (!levels || indent - outerLists[levels - 1] > 3) return null;
    return getNestedTable(doc, index + 1, levels);
  }
  let nextListTable = null;
  let afterListTable = -1;
  let previousDepth = 0;
  let lastSeparator = -2;
  let start = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const from = start;
    start += line.length + 1;
    // 保存每层列表正文的起始列，给引用正文、段间留白和表格共享。
    // 超过父项正文三列的额外缩进是代码，不把里面的表格示例变成控件。
    const indent = indentColumns(line);
    // 复选框后的文字可以另起一行且不缩进。Markdown 仍将其视作同一段，
    // 此时提前弹出父项会把下一行缩进的子任务误认成代码。
    const previousRow = listRows.get(index);
    const lazyTask = previousRow?.task && (previousRow.marker || !previousRow.empty) && !indent &&
      line && isBodyLine(line) && !sections.has(index) && !blocks.has(index)
      ? { ...previousRow, marker: null, width: 0, empty: false } : null;
    if (line.trim() && !lazyTask) {
      while (outerLists.length && indent < outerLists.at(-1)) outerLists.pop();
    }
    const withinList = indent - (outerLists.at(-1) ?? 0) <= 3;
    // 子项退层后，原来的缩进可能已超过父项正文四列。行首的 > 在代码内是字面量。
    if (!withinList && outerLists.length && line.trim() && !lines[index + 1]?.trim()) indentedEdges.add(index);
    const marker = withinList && /^\s*([-+*]|\d+[.)])\s+/.exec(line);
    // 子列表、缩进续文和空行不重置父级编号。回到父级或离开列表时丢弃更深层计数。
    let number;
    if (marker) {
      const label = marker[1];
      if (label.length > 1 && label.length <= 10) number = listNumber(label, numbers[outerLists.length]);
      numbers[outerLists.length] = number;
      // 标记后的 1–4 列空白都参与缩进。空条目和额外缩进代码只计一列。
      const end = indent + label.length;
      const column = quoteIndentWidth("", marker[0]);
      outerLists.push(column > end + 4 || line === marker[0] ? end + 1 : column);
    }
    if (line.trim()) numbers.length = outerLists.length;
    const quote = withinList && quoteMarker.exec(line);
    const lists = quote ? outerLists.length : 0;
    const depth = quote ? quote[0].split(">").length - 1 : 0;
    // 嵌套提示块结束后，外层引用仍然可以分段。
    if (depth < calloutDepth) calloutDepth = 0;
    if (depth && !calloutDepth && /^\s*\[![^\]]+\]/.test(line.slice(quote[0].length))) calloutDepth = depth;
    const inCallout = calloutDepth !== 0;
    if (!depth || inCallout) repairQuote = false;
    const content = quote && !inCallout ? line.slice(quote[0].length) : "";
    if (depth !== previousDepth || inCallout) listColumns.length = 0;
    previousDepth = depth;
    const beforeSoft = softReturns.has(from - 1);
    const afterSoft = softReturns.has(from + line.length);
    const soft = beforeSoft || afterSoft;
    // 引用中的代码、公式与表格可能属于某个列表项。只按块首的缩进调整层级，
    // 不让块内源码或结束围栏清空列表，否则后续正文会回到引用的最左端。
    const item = quote && !inCallout ? quotedItem(content, listColumns, soft, quote[0]) : null;
    const section = sections.get(index);
    if (section) {
      if (section.indented) {
        let at = from;
        for (let row = index; row <= section.lastIndex; row++) {
          const indent = codeIndentPrefix.exec(lines[row])?.[0].length ?? 0;
          const classes = "paperlive-indented-code" + (row === index ? " paperlive-code-first" : "") +
            (row === section.lastIndex ? " paperlive-code-last" : "");
          decorations.push(Decoration.line({ class: classes }).range(at));
          textStarts[row] = at + indent;
          if (indent) decorations.push(headingMarker.range(at, at + indent));
          at += lines[row].length + 1;
        }
      } else if (section.preview) {
        if (!inCallout) addFences(index, section);
        decorations.push(Decoration.replace({
          block: true,
          reveal: "quoted-code",
          widget: new QuotedCodeWidget(section, quoteIndent(line, lists, item?.level)),
        }).range(from, section.to));
      }
      start = section.to + 1;
      index = section.lastIndex;
      continue;
    }
    const math = blocks.get(index);
    if (math) {
      if (!inCallout) addFences(index, math);
      decorations.push(Decoration.replace({
        block: true,
        inclusive: true,
        reveal: math.quoted ? "quoted-math" : "block-math",
        widget: new FormulaWidget(text.slice(from, math.to), math, math.quoted ? quoteIndent(line, lists, item?.level) : undefined),
      }).range(from, math.to));
      index = math.lastIndex;
      start = math.to + 1;
      continue;
    }
    body[index] = Number(isBodyLine(line, !outerLists.length));
    const edge = !inCallout && spaceAtViewportEdge(index, marker, quote, item);
    if (edge) decorations.push(edge.range(from));
    if (!quote && withinList && outerLists.length) {
      const row = lazyTask ?? listTextRow(line, marker, outerLists.length, previousRow, beforeSoft, afterSoft, number);
      if (row) {
        listRows.set(index + 1, row);
        const textStart = from + row.width;
        if (row.task || !row.marker) textStarts[index] = textStart;
        if (!row.marker) {
          // 收起续行缩进，实际列宽交给整行的 padding。退格与方向键只跨一次边界。
          decorations.push(Decoration.line({
            class: "paperlive-list-continuation", attributes: { style: "--paperlive-list-depth:" + row.level },
          }).range(from));
          if (row.width) {
            decorations.push(hiddenPadding.range(from, textStart));
            boundaries.push(paragraphBoundary.range(from - 1, textStart));
          }
        }
      }
    }
    if (item && /[ \t]$/.test(item.lead)) {
      const bodyText = content.slice(item.width);
      if (isBodyLine(bodyText) && !/^(?:\[[^\]]?\](?:\s|$)|\x60{3}|~{3})/.test(bodyText)) {
        quotedItems.set(index + 1, item);
        // 空条目的缩进已由 hiddenPadding 隔开。已有内容的条目保留原始空格和链接位置。
        if (!item.empty) decorations.push(quoteInput.range(from + quote[0].length + item.width));
        // 只在同一条目的连续正文间跳过引用符与缩进。退格不能跨过其他条目或段落。
        const previous = quotedItems.get(index);
        if (!item.marker && previous && previous.level === item.level &&
            lines[index - 1].indexOf(">") === line.indexOf(">")) {
          const before = lines[index - 1].replace(quoteMarker, "").slice(previous.width);
          boundaries.push(textBoundary(before, bodyText, from - 1, from + quote[0].length + item.width));
        }
      }
    }
    if (quote && !inCallout && !item) {
      // 兼容 >正文 和 >  正文。更多缩进可能是代码或列表续行。
      const paragraph = content.replace(/^ /, "");
      if (isBodyLine(paragraph)) quotedText[index] = quote[0].length;
    }
    if (!line.trim() || (quote && /^(?:[ \t]*>)+[ \t]*$/.test(line))) {
      // 单独的换行已经能由 Markdown 表示。只记住与空行相邻、重开时会混淆的换行符。
      if (beforeSoft) ambiguous.add(from - 1);
      if (afterSoft) ambiguous.add(from + line.length);
      // 连续空行里，块间距和段间距共用同一个限制。每两个间距之间必须留一行给光标。
      const canSpace = !soft && index > lastSeparator + 1;
      // 只有原文中的空行可合并。选中任一空行时，showSelection 会展开整个间距。
      const pair = canSpace && !inCallout && index > 0 && index + 2 < lines.length &&
        pairedBlockSpace(lines, index, start, softReturns, quote, outerLists, edges);
      if (pair) {
        const next = lines[index + 1];
        decorations.push(blankLine.range(from), blankLine.range(start));
        decorations.push(spaceDecoration(pair, depth, lists).range(from, start + next.length));
        spacing.add(index + 1);
        spacing.add(index + 2);
        if (quote) quotedText[index + 1] = next.length;
        else body[index + 1] = 1;
        index++;
        start += next.length + 1;
        lastSeparator = index;
        continue;
      }
      if (!line && body[index - 1] && index + 1 < lines.length && !sections.has(index + 1) &&
          isBodyLine(lines[index + 1], !outerLists.length) && canSpace) {
        // 已有段落之间的两个空行和一个空行呈现相同的间距。Shift+Enter
        // 新增的行始终可以落笔，不合并文末空行或块级语法旁的空行。
        // 在分隔符任一侧再按 Enter 时，用原来的位置区分新、旧两段间距。
        const after = lines[index + 2];
        const pairedParagraph = lines[index + 1] === "" && after !== undefined && !softReturns.has(start) &&
          !sections.has(index + 2) && !blocks.has(index + 2) && isBodyLine(after, !outerLists.length) &&
          (after !== "" || previousPairs?.has(from) || softReturns.has(start + 1));
        const end = pairedParagraph ? start : from;
        const following = pairedParagraph ? after : lines[index + 1];
        body[index] = 0;
        boundaries.push(textBoundary(lines[index - 1], following, from - 1, end + 1));
        decorations.push(paragraphGap.range(from, end));
        spacing.add(index + 1);
        if (pairedParagraph) {
          paragraphPairs.add(from);
          spacing.add(index + 2);
          index++;
          start++;
        }
        lastSeparator = index;
      } else {
        decorations.push(blankLine.range(from));
        // 列表的段落分隔行可能只含制表符，表格上下另有独立间距。
        nextListTable = canSpace && !line.trim() ? listTableAt(index + 1) : null;
        const besideListTable = !line.trim() && (nextListTable !== null || afterListTable === index);
        const space = canSpace && blockSpace(lines, index, { inCallout, lists, besideListTable, outerLists, edges });
        if (space) {
          decorations.push(space.range(from, from + line.length));
          spacing.add(index + 1);
          lastSeparator = index;
        }
      }
      if (item) decorateQuote(decorations, from, quote[0], depth, item, repairQuote, lists);
      if (!quotedText[index] || lastSeparator === index) continue;
    }

    // 只跨过同层普通引用之间的换行和标记。向左、向右和退格都一步到达相邻正文，
    // 保留额外的空格，不跨进列表、表格、提示块或更深一层引用。
    if (quotedText[index]) {
      decorations.push(quoteInput.range(from + quotedText[index]));
      const gap = lastSeparator === index - 1 && quotedText[index - 1];
      const previous = gap ? index - 2 : index - 1;
      if (quotedText[previous] && quoteDepth(lines[previous]) === depth &&
          (!gap || quoteDepth(lines[index - 1]) === depth) && lines[previous].indexOf(">") === line.indexOf(">")) {
        const end = previous === index - 1 ? from - 1 : from - 2 - lines[index - 1].length;
        boundaries.push(textBoundary(lines[previous].slice(quotedText[previous]), content, end, from + quotedText[index]));
      }
      if (!content.trim()) {
        decorateQuote(decorations, from, quote[0], depth, null, repairQuote, lists);
        continue;
      }
    } else if (body[index - 1] && line.startsWith("<u>") && lines[index - 1].endsWith("</u>")) {
      boundaries.push(textBoundary(lines[index - 1], line, from - 1, from));
    }

    let table;
    if (!inCallout && line.includes("|")) {
      if (quote) table = getNestedTable(doc, index + 1, lists, item?.level);
      else table = nextListTable?.from === from ? nextListTable : listTableAt(index);
    }
    if (table) {
      if (!table.indent.depth) afterListTable = table.lastLineNumber;
      decorations.push(Decoration.replace({
        widget: new NestedTableWidget(plugin, table.markdown, table.from, table.indent),
        block: true,
        reveal: "table",
      }).range(table.from, table.to));
      index = table.lastLineNumber - 1;
      start = table.to + 1;
      continue;
    }

    // 已有表格、代码示例、提示块及引用内的普通正文都不能触发自动建表。
    if (!inCallout && withinList && line.includes("|") && tableRow.test(quote ? content : line)) {
      const pipes = cellPipes(line);
      const isolated = [lines[index - 1], lines[index + 1]].every(neighbor =>
        !neighbor || !tableRow.test(neighbor.replace(quoteMarker, "")));
      if (isolated && pipes.length >= 2 && pipes.at(-1) === line.trimEnd().length - 1 &&
          !tableSeparatorPattern.test(line.slice(pipes[0]).trimEnd()) &&
          /[^|\s]/.test(line.slice(pipes[0] + 1, pipes.at(-1)))) {
        headers.set(index + 1, {
          prefix: line.slice(0, pipes[0]), columns: pipes.length - 1, nested: Boolean(quote) || indent >= 4,
        });
      }
    }

    if (line.includes("![")) {
      if (singleImage.test(line)) decorations.push(imageLine.range(from));
      else {
        const image = multilineImage(doc, index, plugin.app, notePath);
        if (image) {
          decorations.push(Decoration.replace({
            block: true, reveal: "image", widget: new MultilineImageWidget(image),
          }).range(from, image.to));
          index = image.next - 1;
          embedEdges.add(index);
          start = image.to + 1;
          continue;
        }
      }
    }
    if (!inCallout && withinList && hasHardBreak(line, lines[index + 1], depth)) {
      // HyperMD 会把两个空格拆进不同的 span。只给最后一个字符加提示，避免画两次。
      decorations.push(hardBreak.range(start - 2, start - 1));
    }
    if (!inCallout && withinList && line.includes("](") &&
        (body[index] || quotedText[index] || listItem.test(content || line) ||
          headingStart.test(content || line) || (outerLists.length && isBodyLine(line.trimStart())))) {
      linkLines.add(index + 1);
      if (line.includes("[[")) decorateReferences(decorations, line, from);
    }
    if (!inCallout && withinList && line.includes("`") && !line.includes("``") &&
        (body[index] || quotedText[index] || quotedItems.has(index + 1) || listItem.test(line))) {
      keepCodePunctuation(decorations, outer, line, from);
    }
    // 列表标记之后也可以是标题。保留列表的圆点和缩进，只收起标题标记。
    const headingOffset = item?.width ?? 0;
    const heading = quote && !inCallout && quotedHeadingPattern.exec(content.slice(headingOffset));
    if (heading) {
      const level = heading[1].length;
      decorations.push(Decoration.line({
        class: "typora-quote-heading typora-quote-heading-" + level,
      }).range(from));
      const markerFrom = from + quote[0].length + headingOffset;
      decorations.push(headingMarker.range(markerFrom, markerFrom + heading[0].length));
      textStarts[index] = markerFrom + heading[0].length;
    } else {
      const prefix = headingStart.exec(line);
      if (prefix && prefix[0].length < line.length) {
        decorations.push(headingMarker.range(from, from + prefix[0].length));
        textStarts[index] = from + prefix[0].length;
      } else if (item && quotedItems.has(index + 1)) {
        textStarts[index] = from + quote[0].length + item.width;
      } else if (marker && !/^(?: *[-*_]){3,} *$/.test(line) && !/^\[.\](?:\s|$)/.test(line.slice(marker[0].length))) {
        textStarts[index] = from + marker[0].length;
        // 只替换数字，保留句点和真实空格，让空条目的拼音输入仍有原生文本落点。
        if (number && String(number.ordinal) !== marker[1].slice(0, -1)) {
          const left = from + marker[0].indexOf(marker[1]);
          decorations.push(Decoration.replace({
            widget: new ListOrdinal(String(number.ordinal), false), reveal: "ordinal",
          }).range(left, left + marker[1].length - 1));
        }
        // 只标记多位编号。位置随当前源码更新，不拆分输入法正在编辑的文本节点。
        if (marker[1].length > 2) {
          decorations.push(Decoration.line({
            attributes: { style: "--paperlive-number-width:" + (marker[1].length - 1) + "ch" },
          }).range(from));
        }
      }
    }

    if (quote && !inCallout) {
      if (!repairQuote && hasUnderlinedGeneric(content)) repairQuote = true;
      if (quotedText[index] || heading || item || depth > 1 || repairQuote || lists) {
        decorateQuote(decorations, from, quote[0], depth, item, repairQuote, lists);
      }
      if (repairQuote) restoreQuoteFormatting(decorations, outer, from + quote[0].length, content);
    }
    if (!inCallout && !repairQuote && withinList && line.includes("**") &&
        (body[index] || quotedText[index] || quotedItems.has(index + 1) || marker)) {
      const pairs = cjkStrongPairs(line);
      for (const [i, pair] of pairs.entries()) {
        const left = from + pair.from, right = from + pair.to;
        decorations.push(headingMarker.range(left, left + 2), headingMarker.range(right - 2, right));
        decorations.push(Decoration.mark({ class: "cm-strong paperlive-strong" }).range(left + 2, right - 2));
        const next = pairs[i + 1];
        if (pair.repair && next && next.from > pair.to) {
          decorations.push(Decoration.mark({ class: "paperlive-between-strong" }).range(right, from + next.from));
        }
      }
    }
    while (formulaIndex < formulas.length && formulas[formulaIndex].from < start) {
      const formula = formulas[formulaIndex++];
      if (formula.from < from) continue;
      const raw = text.slice(formula.from, formula.to);
      decorations.push(inlineMathRun.range(formula.from, formula.to));
      decorations.push(Decoration.replace({
        // 非活动行会用另一条 replace 隐藏开头的反斜杠。先覆盖整个公式，避免控件被吞掉。
        inclusiveStart: true,
        widget: new FormulaWidget(raw, formula),
        reveal: "math",
      }).range(formula.from, formula.to));
    }
  }
  return {
    decorations: Decoration.set(decorations, true), boundaries: Decoration.set(boundaries),
    outer: Decoration.set(outer, true), body, textStarts, quotedText, quotedItems, listRows, linkLines, softReturns, fences, codeEdges, spacing, paragraphPairs, headers,
    notePath, ambiguous: [...ambiguous],
    breakSignature: notePath && ambiguous.size ? layoutFingerprint(text) : null,
  };
}

// 上下键路过链接时，展开的长网址会产生临时折行，离开时下一行又回到同一高度。
// 只折叠当前链接的语法，不截获方向键。点击、横移或开始编辑后由原生编辑器显示源码。
const linkSyntax = Decoration.replace({});
// 只在光标经过时检查这一行。用等长占位符跳过代码、公式和双链，保持 CodeMirror 的 UTF-16
// 偏移不变。链接文字里的代码仍属于文字，代码示例里的链接则不能隐藏。
const linkLiterals = /\\[\\\x60]|(?<!\x60)(\x60+)(?!\x60).*?(?<!\x60)\1(?!\x60)|\[\[.*?\]\]|\\\(.+?\\\)|\\\[.+?\\\]|\$\$[^$]+\$\$|\$[^$\s][^$]*\$/g;
// 支持尖括号包裹的路径、网址中的一层配对括号及可选的链接标题。
const linkLabel = /(?<![!\\\[])\[((?:\\.|[^\\\[\]])+)\]\([ \t]*/;
const linkTarget = /(?:<(?:\\.|[^<>\\])+>|(?:\\.|[^\s()\\<>]|\((?:\\.|[^()\\])*\))+)/;
const linkTitle = /(?:[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^()]*\)))?[ \t]*\)/;
const inlineLink = new RegExp(linkLabel.source + linkTarget.source + linkTitle.source, "g");

// 一对方括号包住多个数字链接时，HyperMD 会把开头的 [[ 当成双链，
// 把网址也排进正文。只接管完整的 HTTP(S) 数字引用，不改变双链、代码和不完整输入。
const numberedLink = /\[(\d+)\]\((https?:\/\/(?:[^\s()[\]<>\\]|\([^\s()]*\))+)\)/iy;
const referenceComma = /[ \t]*[,，、][ \t]*(?=\[)/y;

function decorateReferences(decorations, line, from) {
  const searchable = line.replace(linkLiterals, raw => "\0".repeat(raw.length));
  for (const group of searchable.matchAll(/(?<![!\\\[])\[(?=\[\d+\]\(https?:\/\/)/gi)) {
    const entries = [];
    let at = group.index + 1;
    while (at < searchable.length) {
      numberedLink.lastIndex = at;
      const link = numberedLink.exec(searchable);
      if (!link || link[0].includes("\0")) break;
      at = numberedLink.lastIndex;
      referenceComma.lastIndex = at;
      const comma = referenceComma.exec(searchable);
      entries.push({ label: link[1], url: link[2], offset: link.index - group.index + 1, comma: comma?.[0] ?? "" });
      if (!comma) break;
      at = referenceComma.lastIndex;
    }
    if (!entries.length || entries.at(-1).comma || searchable[at] !== "]" || /[\](]/.test(searchable[at + 1])) continue;
    const source = line.slice(group.index, at + 1);
    decorations.push(Decoration.replace({
      widget: new ReferenceWidget(source, entries), reveal: "reference",
    }).range(from + group.index, from + at + 1));
  }
}

class ReferenceWidget extends WidgetType {
  constructor(source, entries) {
    super();
    this.source = source;
    this.entries = entries;
  }

  eq(other) { return this.source === other.source; }

  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const span = doc.createElement("span");
    span.className = "paperlive-references";
    span.append("[");
    for (const entry of this.entries) {
      const link = doc.createElement("a");
      link.textContent = entry.label;
      link.href = entry.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.dataset.offset = entry.offset;
      span.append(link, entry.comma);
    }
    span.append("]");
    // 普通点击定位到对应的编号。保留 Cmd/Ctrl 点击、右键和中键的原生链接行为。
    span.addEventListener("mousedown", event => {
      if (event.button === 0 && !event.metaKey && !event.ctrlKey) event.preventDefault();
    });
    span.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const from = view.posAtDOM(span, 0);
      const offset = Number(event.target.closest("a")?.dataset.offset ?? 1);
      view.dispatch({ selection: { anchor: from + offset }, scrollIntoView: true });
      view.focus();
    });
    return span;
  }
}

function linkAtCaret(state, index) {
  const { main, ranges } = state.selection;
  if (!main.empty || ranges.length !== 1) return [];
  const line = state.doc.lineAt(main.head);
  if (!index.linkLines.has(line.number)) return [];
  const searchable = line.text.replace(linkLiterals, literal => "x".repeat(literal.length));
  for (const match of searchable.matchAll(inlineLink)) {
    const from = line.from + match.index;
    const endLabel = from + match[1].length + 1;
    const to = from + match[0].length;
    if ((main.head >= from && main.head <= endLabel) || main.head === to) {
      return [linkSyntax.range(from, from + 1), linkSyntax.range(endLabel, to)];
    }
  }
  return [];
}

// 点击目录只是在导航。标题首字前的光标会让宿主展开整行的粗体或链接，
// 本次跳转保持其收起，下一次点击、移动或输入照常交给编辑器。
function headingAtJump(state, index, anchor) {
  const line = state.doc.lineAt(anchor);
  const title = state.sliceDoc(anchor, line.to).trimEnd();
  const pair = /^(\*\*|==|~~|\x60+)(?=\S).+\1$/.exec(title);
  if (!pair) return linkAtCaret(state, index);
  const length = pair[1].length;
  return [
    linkSyntax.range(anchor, anchor + length),
    linkSyntax.range(anchor + title.length - length, anchor + title.length),
  ];
}

const quotedMathEnd = Decoration.line({ class: "paperlive-quoted-math-end" });

function showSelection(index, selection, add, moving) {
  const { main } = selection;
  if (selection.ranges.length === 1 && main.empty) {
    index.between(main.head, main.head, (from, to, decoration) => {
      const widget = decoration.spec.widget;
      const formula = widget?.formula;
      if (!formula?.block || (formula.native && !formula.quoted)) return;
      // 引用里的 $$ 会把每一行的 > 也传给原生预览。复用去掉引用前缀的 TeX，
      // 仅标记当前公式的结束行，保留正文中的比较运算符和其他公式的原生预览。
      if (formula.quoted) {
        const prefix = quotePrefix(formula.depth);
        let position = from;
        for (const line of widget.source.split("\n")) {
          decorateQuote(add, position, prefix.exec(line)[0], formula.depth, null, true, widget.indent.lists);
          if (position + line.length === to && formula.native) add.push(quotedMathEnd.range(position));
          position += line.length + 1;
        }
      }
      add.push(Decoration.widget({ widget, block: true, side: 1, reveal: "math-preview" }).range(to));
    });
  }
  return index.update({
    add, sort: true,
    filterFrom: selection.ranges[0].from,
    filterTo: selection.ranges[selection.ranges.length - 1].to,
    filter(from, to, decoration) {
      const { reveal } = decoration.spec;
      if (!reveal) return true;
      if (reveal === "reference" && moving && main.empty) return true;
      if (reveal === "spacing") {
        return !selection.ranges.some(range => range.empty && range.head >= from && range.head <= to);
      }
      return !selection.ranges.some(range => {
        // 打开笔记时默认光标在第一个字符之前，此时应当直接看到目录。
        if (reveal === "contents") return range.from < to && range.to > from;
        if (decoration.spec.block || reveal === "ordinal") return range.from <= to && range.to >= from;
        // 跨段拖选经过完整的行内公式或标题标记时保持排版，避免折行把选区推离鼠标。
        // 光标或选区端点进入源码时仍然展开，复制始终读取原始 Markdown。
        if ((reveal === "math" || reveal === "math-run") && range.from <= from && range.to >= to) return false;
        if (reveal === "marker") {
          if (range.from < from && range.to >= to) return false;
          return range.from < to && range.to >= from;
        }
        return range.from < to && range.to > from;
      });
    },
  });
}

const editorFocus = StateEffect.define();

function previewState(index, selection, focused, extra = [], moving = false) {
  // 切到另一个分栏后，Obsidian 仍保留旧选区。此时只收起预览源码，不调整光标或撤销栈。
  return { index, focused, visible: focused ? showSelection(index.decorations, selection, extra, moving) : index.decorations };
}

function previewHeading(state, index, focused, anchor) {
  const marks = headingAtJump(state, index, anchor);
  return { ...previewState(index, state.selection, focused, marks), headingAnchor: anchor };
}

module.exports = class QuoteListLivePreview extends Plugin {
  async onload() {
    await loadMathJax();
    const lineBreaks = new SoftReturnCache(this.app);
    this.lineBreaks = lineBreaks;
    const verticalMoves = new WeakSet();
    const pathOf = state => editorInfoField && state.field(editorInfoField, false)?.file?.path;
    const build = (state, focused = true, softReturns, previousPairs) => {
      if (!state.field(editorLivePreviewField, false)) return null;
      const path = pathOf(state);
      const index = indexDocument(state.doc, this, path, softReturns ?? lineBreaks.restore(path, state.doc), previousPairs);
      return previewState(index, state.selection, focused);
    };
    const field = StateField.define({
      create: build,
      update(value, transaction) {
        const state = transaction.state;
        const focus = transaction.effects.find(effect => effect.is(editorFocus));
        const focused = focus?.value ?? value?.focused ?? true;
        // 同一编辑器可复用到另一篇笔记，也可能先创建空文档再载入全文。
        if ((value && value.index.notePath !== pathOf(state)) ||
            (!value && state.field(editorLivePreviewField, false)) ||
            (transaction.docChanged && !transaction.startState.doc.length &&
              !transaction.effects.some(effect => effect.is(softReturn)))) {
          return build(state, focused);
        }
        // 目录跳转后，宿主可能异步重设焦点、同步相同的光标或重配编辑器。
        // 保留本次跳转，直到真正移动、点击正文或编辑。换文件时上面的分支会清空状态。
        const anchor = transaction.effects.find(effect => effect.is(contentsJump))?.value ?? value?.headingAnchor;
        const keepHeading = anchor != null && !transaction.docChanged && !transaction.isUserEvent("select.pointer") &&
          state.selection.ranges.length === 1 && state.selection.main.empty && state.selection.main.head === anchor;
        if (transaction.docChanged || transaction.reconfigured ||
            Boolean(value) !== Boolean(state.field(editorLivePreviewField, false))) {
          const next = build(state, focused, mapSoftReturns(value?.index, transaction),
            mapBreakPositions(value?.index.paragraphPairs, transaction.changes));
          keepSplitBoundary(transaction, value?.index, next?.index);
          keepFormatSplits(transaction, value?.index, next?.index);
          return next && keepHeading ? previewHeading(state, next.index, focused, anchor) : next;
        }
        if (!value || (!transaction.selection && !focus)) return value;
        if (keepHeading) return previewHeading(state, value.index, focused, anchor);
        const moving = transaction.selection && verticalMoves.has(transaction.startState);
        return previewState(value.index, state.selection, focused, moving ? linkAtCaret(state, value.index) : [], moving);
      },
      provide: field => [
        Prec.highest(EditorView.decorations.from(field, value => value?.visible ?? Decoration.none)),
        Prec.lowest((EditorView.outerDecorations ?? EditorView.decorations).from(field,
          value => value?.index.outer ?? Decoration.none)),
      ],
    });
    this.previewField = field;
    this.registerEditorExtension([
      ViewPlugin.define(view => new WidgetPreview(view, this)),
      field,
      EditorState.transactionFilter.of(transaction =>
        verticalMoves.has(transaction.startState) ? landOnText(transaction, field) : joinFormatBreak(transaction, field)),
      invertedEffects.of(transaction => restoreBreaks(transaction, field)),
      EditorView.atomicRanges.of(view => view.state.field(field, false)?.index.boundaries ?? Decoration.none),
      EditorView.mouseSelectionStyle.of((view, event) => gapSelection(view, event, field)),
      Prec.highest(EditorView.domEventHandlers({
        keydown(event, view) {
          if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.isComposing && !view.composing &&
              !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
            // 仅标记同一个按键触发的选区变化。补全菜单或文档边缘可能消耗本次按键。
            const start = view.state;
            const index = start.field(field, false)?.index;
            if (index && !event.defaultPrevented && event.keyCode !== 229 &&
                event.target.closest(".cm-content") === view.contentDOM &&
                !view.dom.closest(".cm-table-widget, .cm-embed-block, .callout") &&
                !start.readOnly && start.facet(EditorView.editable) &&
                !view.dom.ownerDocument.querySelector(".suggestion-container, .cm-tooltip-autocomplete")) {
              verticalMoves.add(start);
              Promise.resolve().then(() => verticalMoves.delete(start));
              if (moveAcrossBlock(view, index, event.key === "ArrowDown")) return true;
            }
          }
          return handleReturn(event, view, field);
        },
      })),
      EditorView.focusChangeEffect?.of((state, focused) =>
        state.field(field, false) ? editorFocus.of(focused) : null) ?? [],
    ]);
    this.registerMarkdownPostProcessor(async (element, context) => {
      if (/\[toc\]/i.test(element.textContent)) await renderReadingContents(element, context, this);
      await renderReadingSection(element, context);
      preserveReadingSpaces(element);
      markPythonTokens(element);
    });
  }
};
