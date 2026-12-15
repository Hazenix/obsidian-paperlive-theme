const { editorLivePreviewField, finishRenderMath, loadMathJax, MarkdownRenderer, Plugin, renderMath } = require("obsidian");
const { Prec, StateField } = require("@codemirror/state");
const { Decoration, EditorView, ViewPlugin, WidgetType } = require("@codemirror/view");

const quotedListMarker = Decoration.mark({ class: "typora-quote-list-marker" });
const quotedListPattern = /^(?:[ \t]{0,3}>[ \t]*)+[ \t]*[-+*](?=[ \t]|$)/;
const quotedHeadingPattern = /^(?:[ \t]{0,3}>[ \t]*)+([#]{1,6})(?=[ \t])/;
const quotedTableLinePattern = /^([ \t]{0,3}(?:>[ \t]*)+)(\|.*\|)[ \t]*$/;
const tableSeparatorPattern = /^\|(?:[ \t]*:?-{3,}:?[ \t]*\|)+$/;

// 引用表格没有原生单元格编辑器。只替换实际编辑的单元格，保留分隔线、空格和引用层级。
function cellRange(doc, start, row, column) {
  const number = doc.lineAt(start).number + row + (row > 0 ? 1 : 0);
  if (number > doc.lines) return null;
  const line = doc.line(number);
  const match = quotedTableLinePattern.exec(line.text);
  if (!match) return null;
  const pipes = [];
  for (let index = match[1].length; index < line.length; index++) {
    if (line.text[index] === "\\") index++;
    else if (line.text[index] === "|") pipes.push(index);
  }
  if (column + 1 >= pipes.length) return null;
  const raw = line.text.slice(pipes[column] + 1, pipes[column + 1]);
  const from = line.from + pipes[column] + 1 + (raw.length - raw.trimStart().length);
  return { from, to: from + raw.trim().length, value: raw.trim() };
}

const nextCell = new WeakMap();

function enableTableEditing(view, container, start) {
  const cells = [...container.querySelectorAll("th, td")];
  let finish;
  function edit(index) {
    const cell = cells[index];
    if (!cell || view.state.readOnly || !view.state.facet(EditorView.editable)) return;
    const doc = view.state.doc;
    const row = cell.parentElement.rowIndex;
    const column = cell.cellIndex;
    const range = cellRange(doc, start, row, column);
    if (!range) return;
    const input = container.ownerDocument.createElement("input");
    input.type = "text";
    input.className = "paperlive-cell-input";
    input.setAttribute("aria-label", "表格第 " + (row + 1) + " 行第 " + (column + 1) + " 列");
    input.value = range.value;
    const original = [...cell.childNodes];
    cell.replaceChildren(input);
    finish = (save, next, focus = true) => {
      if (!finish || !cell.contains(input)) return;
      finish = null;
      // 点击、取消和外部同步都不能触发对旧偏移的写入。
      const value = input.value.replace(/\\.|[|]/g, part => part === "|" ? "\\|" : part);
      cell.replaceChildren(...original);
      if (!view.state.doc.eq(doc) || !view.dom.contains(container)) return;
      if (save && value !== range.value && !view.state.readOnly && view.state.facet(EditorView.editable)) {
        if (cells[next]) nextCell.set(view, { start, index: next });
        view.dispatch({ changes: { from: range.from, to: range.to, insert: value }, userEvent: "input.type" });
        if (cells[next]) return;
      } else if (cells[next]) {
        edit(next);
        return;
      }
      if (focus) view.focus();
    };
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.isComposing || !["Enter", "Tab", "Escape"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Tab" ? index + (event.shiftKey ? -1 : 1) : undefined;
      finish?.(event.key !== "Escape", next);
    });
    input.addEventListener("blur", () => finish?.(true, undefined, false), { once: true });
    input.focus({ preventScroll: true });
    input.select();
  }

  container.addEventListener("mousedown", event => {
    if (event.button !== 0 || event.target.closest("a, button, input")) return;
    const index = cells.indexOf(event.target.closest("th, td"));
    event.preventDefault();
    if (event.altKey || index < 0) {
      finish?.(true);
      view.dispatch({ selection: { anchor: start } });
      view.focus();
    } else if (finish) finish(true, index);
    else edit(index);
  });
  const pending = nextCell.get(view);
  if (pending?.start === start && view.dom.contains(container)) {
    nextCell.delete(view);
    edit(pending.index);
  }
}

class QuotedTableWidget extends WidgetType {
  constructor(plugin, markdown, start, indent) {
    super();
    this.plugin = plugin;
    this.markdown = markdown;
    this.start = start;
    this.indent = indent;
  }

  eq(other) {
    return this.markdown === other.markdown && this.start === other.start && this.indent === other.indent;
  }

  toDOM(view) {
    const container = view.dom.ownerDocument.createElement("div");
    container.className = "typora-quote-table markdown-rendered";
    container.style.marginInlineStart = `${this.indent}ch`;
    void MarkdownRenderer.renderMarkdown(this.markdown, container, "", this.plugin)
      .then(() => renderFormulas(container, this.markdown))
      .then(() => enableTableEditing(view, container, this.start))
      .catch(error => console.warn("Paperlive: quoted table rendering failed", error));
    return container;
  }
}

function getQuotedTable(doc, firstLineNumber) {
  if (firstLineNumber >= doc.lines) return null;
  const header = doc.line(firstLineNumber);
  const headerMatch = quotedTableLinePattern.exec(header.text);
  if (!headerMatch) return null;
  const separator = doc.line(firstLineNumber + 1);
  const separatorMatch = quotedTableLinePattern.exec(separator.text);
  if (!separatorMatch || separatorMatch[1] !== headerMatch[1] ||
      !tableSeparatorPattern.test(separatorMatch[2])) return null;

  const rows = [headerMatch[2], separatorMatch[2]];
  let lastLine = separator;
  for (let number = firstLineNumber + 2; number <= doc.lines; number++) {
    const line = doc.line(number);
    const match = quotedTableLinePattern.exec(line.text);
    if (!match || match[1] !== headerMatch[1]) break;
    rows.push(match[2]);
    lastLine = line;
  }
  return {
    from: header.from,
    to: lastLine.to,
    lastLineNumber: lastLine.number,
    markdown: rows.join("\n"),
    indent: /^\s*/.exec(headerMatch[1])[0].length,
  };
}

// Obsidian 会把引用里的 > 也交给 MathJax。只移除与开头同层的标记，
// 防止把公式本身的 >、矩阵换行或外层引用之外的文字一同吞掉。
function displayBlock(lines, index, from) {
  const opening = /^([ \t]*(?:>[ \t]*)*)(\$\$|\\\[)[ \t]*$/.exec(lines[index]);
  if (!opening) return null;
  const depth = opening[1].split(">").length - 1;
  const prefix = new RegExp("^(?:[ \\t]*>[ \\t]?){" + depth + "}");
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
        native: opening[2] === "$$",
        indent: /^\s*/.exec(opening[1])[0].length,
        editAt: from + lines[index].length + 1 + prefix.exec(lines[index + 1])[0].length,
      };
    }
    if (!body.trim() || body.trim() === opening[2]) break;
    content.push(body);
  }
  return null;
}

function fenceEnd(line, index) {
  const opening = /^(?:[ \t]*>[ \t]*)*[ \t]*(`{3,}|~{3,})/.exec(line);
  if (opening) {
    return new RegExp("^(?:[ \\t]*>[ \\t]*)*[ \\t]*" + opening[1][0] + "{" + opening[1].length + ",}[ \\t]*$");
  }
  if (index === 0 && /^---\s*$/.test(line)) {
    return /^(?:---|\.\.\.)\s*$/;
  }
  return null;
}

// 按文档顺序编号。按 DOM 计数会随着 CodeMirror 滚出视口、回收元素而跳号。
function indexBlocks(lines) {
  const blocks = new Map();
  let position = 0;
  let number = 0;
  let fence = null;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const from = position;
    position += line.length + 1;
    if (fence) {
      if (fence.test(line)) fence = null;
      continue;
    }
    fence = fenceEnd(line, index);
    if (fence) continue;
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
function findMath(text) {
  const formulas = [];
  if (!text.includes("\\(") && !text.includes("\\[")) return formulas;
  const tokens = /^(?:[ \t]*>[ \t]*)*[ \t]*(`{3,}|~{3,})[^\n]*|`+|\\(?:\\|\(|\[)|\$\$?|\[\[|!\[|<(?=[a-z!/])|\]\(/gim;
  if (/^---[ \t]*\r?\n/.test(text)) {
    const end = /\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
    if (end) tokens.lastIndex = end.index + end[0].length;
  }
  let token;
  while ((token = tokens.exec(text))) {
    const [mark, fence] = token;
    const start = tokens.lastIndex;
    if (fence) {
      const close = new RegExp("^(?:[ \\t]*>[ \\t]*)*[ \\t]*" + fence[0] + "{" + fence.length + ",}[ \\t]*$", "gm");
      close.lastIndex = start;
      if (!close.exec(text)) break;
      tokens.lastIndex = close.lastIndex;
      continue;
    }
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
    formulas.push({ from: token.index, to: end + 2, tex, display });
  }
  return formulas;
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

class FormulaWidget extends WidgetType {
  constructor(source, formula) {
    super();
    this.source = source;
    this.formula = formula;
  }

  eq(other) {
    return this.source === other.source && this.formula.from === other.formula.from &&
      this.formula.number === other.formula.number;
  }

  toDOM(view) {
    const element = view.dom.ownerDocument.createElement(this.formula.block ? "div" : "span");
    element.className = "paperlive-formula-editor";
    if (this.formula.block) element.classList.add("paperlive-equation");
    if (this.formula.number) element.dataset.paperliveNumber = this.formula.number;
    if (this.formula.quoted) {
      element.classList.add("paperlive-quoted-formula");
      element.style.marginInlineStart = this.formula.indent + "ch";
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
      if (view.dom.contains(element)) view.requestMeasure();
    }).catch(error => console.warn("Paperlive: MathJax unavailable", error));
    return element;
  }
}

// 部分版本返回整篇文档，部分渲染器只传当前段。必须按段定位，避免把后面的 f(x) 当作前一段的 x。
const readingSources = new WeakMap();
function renderReadingMath(element, context) {
  if (!/[([]/.test(element.textContent) && !element.querySelector(".math-block")) return;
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
    let skip = before.split(visible).length - 1;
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

// Obsidian 的表格单独渲染每个单元格，外层编辑器的 Decoration 无法进入其中。
// 只处理非编辑状态的内容；拖拽手柄、按钮与单元格里的 CodeMirror 由 Obsidian 管理。
class WidgetMathPreview {
  constructor(view) {
    this.view = view;
    this.win = view.dom.ownerDocument.defaultView;
    this.observer = new this.win.MutationObserver(records => {
      if (records.some(record => record.target.closest?.(".cm-table-widget, .callout") ||
          [...record.addedNodes].some(node => node.matches?.(".cm-table-widget, .cm-callout, .callout")))) this.schedule();
    });
    this.observer.observe(view.contentDOM, { childList: true, subtree: true });
    this.schedule();
  }

  update(update) {
    if (update.docChanged || update.viewportChanged || update.startState.field(editorLivePreviewField, false) !==
        update.state.field(editorLivePreviewField, false)) this.schedule();
  }

  schedule() {
    if (this.frame || !this.view.state.field(editorLivePreviewField, false)) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = null;
      const { view } = this;
      if (!view.state.field(editorLivePreviewField, false)) return;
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
      for (const widget of view.contentDOM.querySelectorAll(".cm-table-widget")) {
        const table = widget.querySelector("table.table-editor");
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
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
  }
}

const listStart = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const headingStart = /^ {0,3}#{1,6}[ \t]+/;
const gap = Decoration.line({ class: "paperlive-gap" });
const listGap = Decoration.line({ class: "paperlive-gap paperlive-list-gap" });
const tableGap = Decoration.line({ class: "paperlive-gap paperlive-table-gap" });
const headingGap = Decoration.line({ class: "paperlive-gap paperlive-heading-gap" });
const extraGap = Decoration.line({ class: "paperlive-gap paperlive-extra-gap" });
const headingMarker = Decoration.replace({ reveal: "marker" });

// 在文档变化时建立一次索引。光标移动只需恢复选区内的源码，不重新扫描长笔记。
function indexDocument(doc, plugin) {
  const decorations = [];
  const text = doc.toString();
  const lines = text.split("\n");
  const blocks = indexBlocks(lines);
  const formulas = findMath(text);
  let formulaIndex = 0;
  let fence = null;
  let start = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const from = start;
    start += line.length + 1;
    if (fence) {
      if (fence.test(line)) fence = null;
      continue;
    }
    fence = fenceEnd(line, index);
    if (fence) continue;
    const math = blocks.get(index);
    if (math) {
      decorations.push(Decoration.replace({
        block: true,
        inclusive: true,
        reveal: math.quoted ? "quoted-math" : "block-math",
        widget: new FormulaWidget(text.slice(from, math.to), math),
      }).range(from, math.to));
      index = math.lastIndex;
      start = math.to + 1;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      fence = /^\s*\$\$\s*$/;
      continue;
    }
    if (!line.trim() || /^(?:[ \t]*>)+[ \t]*$/.test(line)) {
      const prev = (lines[index - 1] || "").replace(/^(?:[ \t]*>[ \t]?)+/, "");
      const next = (lines[index + 1] || "").replace(/^(?:[ \t]*>[ \t]?)+/, "");
      let space = gap;
      if (!line.trim() && (/^\s*\|.*\|\s*$/.test(prev) || /^\s*\|.*\|\s*$/.test(next))) space = tableGap;
      else if (listStart.test(prev) && (listStart.test(next) || !next.trim())) space = listGap;
      else if (headingStart.test(prev) || headingStart.test(next)) space = headingGap;
      else if (!prev.trim()) space = extraGap;
      decorations.push(space.range(from));
      continue;
    }

    const table = line.includes(">") && line.includes("|") && getQuotedTable(doc, index + 1);
    if (table) {
      decorations.push(Decoration.replace({
        widget: new QuotedTableWidget(plugin, table.markdown, table.from, table.indent),
        block: true,
        reveal: "table",
      }).range(table.from, table.to));
      index = table.lastLineNumber - 1;
      start = table.to + 1;
      continue;
    }

    const heading = quotedHeadingPattern.exec(line);
    if (heading) {
      const level = heading[1].length;
      decorations.push(Decoration.line({
        class: "typora-quote-heading typora-quote-heading-" + level,
      }).range(from));
      const markerFrom = from + heading[0].length - level;
      decorations.push(headingMarker.range(markerFrom, markerFrom + level + 1));
    } else {
      const prefix = headingStart.exec(line);
      if (prefix && prefix[0].length < line.length) {
        decorations.push(headingMarker.range(from, from + prefix[0].length));
      }
    }

    const match = quotedListPattern.exec(line);
    if (match) {
      const markerFrom = from + match[0].length - 1;
      decorations.push(quotedListMarker.range(markerFrom, markerFrom + 1));
    }
    while (formulaIndex < formulas.length && formulas[formulaIndex].from < start) {
      const formula = formulas[formulaIndex++];
      if (formula.from < from) continue;
      const raw = text.slice(formula.from, formula.to);
      decorations.push(Decoration.replace({
        // 非活动行会用另一条 replace 隐藏开头的反斜杠。先覆盖整个公式，避免控件被吞掉。
        inclusiveStart: true,
        widget: new FormulaWidget(raw, formula),
        reveal: "math",
      }).range(formula.from, formula.to));
    }
  }
  return Decoration.set(decorations, true);
}

function showSelection(index, selection) {
  return index.update({
    filterFrom: selection.ranges[0].from,
    filterTo: selection.ranges[selection.ranges.length - 1].to,
    filter(from, to, decoration) {
      const { reveal } = decoration.spec;
      if (!reveal) return true;
      return !selection.ranges.some(range => {
        if (reveal === "table" || reveal === "quoted-math" || reveal === "block-math") return range.from <= to && range.to >= from;
        if (reveal === "marker") return range.from < to && range.to >= from;
        return range.from < to && range.to > from;
      });
    },
  });
}

module.exports = class QuoteListLivePreview extends Plugin {
  async onload() {
    await loadMathJax();
    const build = state => {
      if (!state.field(editorLivePreviewField, false)) return null;
      const index = indexDocument(state.doc, this);
      return { index, visible: showSelection(index, state.selection) };
    };
    this.registerEditorExtension([ViewPlugin.fromClass(WidgetMathPreview), StateField.define({
      create: build,
      update(value, transaction) {
        const state = transaction.state;
        if (transaction.docChanged || transaction.reconfigured ||
            Boolean(value) !== Boolean(state.field(editorLivePreviewField, false))) return build(state);
        if (!value || !transaction.selection) return value;
        return { index: value.index, visible: showSelection(value.index, state.selection) };
      },
      provide: field => Prec.highest(EditorView.decorations.from(field, value => value?.visible ?? Decoration.none)),
    })]);
    this.registerMarkdownPostProcessor(renderReadingMath);
  }
};
