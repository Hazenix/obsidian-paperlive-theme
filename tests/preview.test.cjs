// 只替代 Obsidian 宿主和 MathJax，选区、装饰冲突和 Markdown DOM 使用真实库。
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
const { EditorState, RangeSet, StateEffect, StateField } = require("@codemirror/state");
const { Decoration, EditorView } = require("@codemirror/view");
const { JSDOM } = require("jsdom");
const markdown = require("markdown-it")();
const { document } = new JSDOM("").window;
const live = StateField.define({ create: () => true, update: value => value });
const fileInfo = StateField.define({ create: () => ({ file: { path: "notes/sample.md" } }), update: value => value });
const host = {
  MarkdownRenderer: { async renderMarkdown(markup, parent) { parent.innerHTML = markdown.render(markup); } },
  Plugin: class {
    registerEditorExtension(extension) { this.extension = extension; }
    registerMarkdownPostProcessor(process) { this.process = process; }
  },
  editorLivePreviewField: live,
  editorInfoField: fileInfo,
  loadMathJax: async () => {},
  finishRenderMath: async () => {},
  renderMath(tex, display) {
    const result = document.createElement("mjx-container");
    result.textContent = tex;
    result.setAttribute("display", String(display));
    return result;
  },
};
const pluginModule = {};
const source = readFileSync(join(__dirname, "../extras/quoted-markdown-live-preview/main.js"), "utf8");
runInNewContext(source, {
  module: pluginModule, console,
  require: name => name === "obsidian" ? host : require(name),
});
const plugin = new pluginModule.exports();
test.before(() => plugin.onload());

function editor(doc, preview = true) {
  return EditorState.create({ doc, extensions: preview ? [live, plugin.extension] : [plugin.extension] });
}

function widgets(state, type = "math") {
  const found = [];
  const [decorations] = state.facet(EditorView.decorations);
  decorations.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.reveal === type) found.push(value.spec.widget);
  });
  return found;
}

// 只读本机已有笔记。在内存中移动光标，不把正文、路径或附件写入测试结果。
const localNotes = process.env.PAPERLIVE_NOTES?.split(require("node:path").delimiter).filter(Boolean);
if (localNotes?.length) test("existing TOCs match body headings and jump by source line in both views", async t => {
  let checked = 0, total = 0;
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    const marker = /^ {0,3}\[toc\][ \t]*$/im.exec(source);
    if (!marker) continue;
    const tokens = markdown.parse(source, {});
    const headings = [];
    for (const [i, token] of tokens.entries()) {
      if (token.type !== "heading_open" || token.level || !token.markup.startsWith("#")) continue;
      const label = tokens[i + 1].children.map(part => part.content).join("").replace(/==/g, "").trim();
      headings.push({ line: token.map[0], label, level: token.tag[1] });
    }
    if (!headings.length) continue;
    checked++;
    total += headings.length;
    await t.test("document " + checked, async t => {
      const { undo } = require("@codemirror/commands");
      const view = mountEditor(t, source);
      const selector = ".paperlive-toc a";
      const check = root => {
        const links = root.querySelectorAll(selector);
        assert.equal(links.length, headings.length);
        for (const [i, link] of links.entries()) {
          assert.equal(link.dataset.level, headings[i].level);
          assert.ok(link.textContent === headings[i].label);
        }
      };
      check(view.contentDOM);
      for (const [i, heading] of headings.entries()) {
        view.contentDOM.querySelectorAll(selector)[i].click();
        const line = view.state.doc.lineAt(view.state.selection.main.head);
        assert.equal(line.number, heading.line + 1);
        if (/^#+ \*\*[^*]+\*\*$/.test(line.text)) {
          const hasStars = () => {
            const node = view.domAtPos(line.from).node;
            const row = (node.nodeType === 3 ? node.parentElement : node).closest(".cm-line");
            assert.ok(row);
            return row.textContent.includes("**");
          };
          assert.equal(hasStars(), false);
          // 宿主会在滚动后补发焦点和选区事务。再次点击标题才应回到源码。
          const [focus] = view.state.facet(EditorView.focusChangeEffect);
          const anchor = view.state.selection.main.head;
          for (const active of [false, true]) view.dispatch({ effects: focus(view.state, active) });
          view.dispatch({ selection: { anchor } });
          assert.equal(hasStars(), false);
          view.dispatch({ effects: StateEffect.appendConfig.of([]) });
          assert.equal(hasStars(), false);
          view.dispatch({ selection: { anchor }, userEvent: "select.pointer" });
          assert.equal(hasStars(), true);
        }
        view.dispatch({ selection: { anchor: marker.index } });
      }
      assert.ok(view.state.doc.toString() === source);
      view.contentDOM.querySelector(".paperlive-toc").click();
      assert.ok(!view.contentDOM.querySelector(selector));
      view.dispatch({ selection: { anchor: marker.index } });
      const line = view.state.doc.line(headings[0].line + 1);
      view.dispatch({ changes: { from: line.from, to: line.to } });
      assert.equal(view.contentDOM.querySelectorAll(selector).length, headings.length - 1);
      assert.ok(undo(view));
      check(view.contentDOM);
      assert.ok(view.state.doc.toString() === source);

      const root = document.createElement("div");
      root.innerHTML = markdown.render(marker[0]);
      const target = [];
      const file = { path };
      const leaf = { view: { file, containerEl: root, setEphemeralState: state => target.push(state.line) } };
      const instance = new pluginModule.exports();
      instance.app = {
        vault: { getFileByPath: name => name === path && file, cachedRead: async note => note === file && source },
        workspace: { getLeavesOfType: () => [leaf] },
      };
      await instance.onload();
      const context = { sourcePath: path, getSectionInfo: () => ({ text: marker[0], lineStart: 0, lineEnd: 0 }) };
      await instance.process(root, context);
      await instance.process(root, context);
      check(root);
      for (const link of root.querySelectorAll(selector)) link.click();
      assert.deepEqual(target, headings.map(heading => heading.line));
    });
  }
  if (!checked) return t.skip("No TOC in the selected notes");
  t.diagnostic(checked + " notes, " + total + " headings");
});

if (localNotes?.length) test("existing notes keep a caret stop between separators", t => {
  let separators = 0;
  for (const path of localNotes) {
    const state = editor(readFileSync(path, "utf8"));
    const positions = [];
    let parsed;
    const [decorations] = state.facet(EditorView.decorations);
    let previous = -1;
    decorations.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.reveal !== "spacing" && !value.spec.paragraphGap) return;
      const line = state.doc.lineAt(from);
      assert.ok(line.number > previous + 1, "Adjacent separators at line " + line.number);
      const end = state.doc.lineAt(to);
      assert.ok(from === line.from && to === end.to);
      if (end.number !== line.number) {
        assert.equal(end.number, line.number + 1);
        const before = state.doc.line(line.number - 1).text;
        const after = state.doc.line(end.number + 1).text;
        const heading = /^ {0,3}#{1,6}[ \t]/;
        const item = /^\s*(?:[-+*]|\d+[.)])\s/;
        if (value.spec.paragraphGap) {
          assert.equal(line.length, 0);
          assert.equal(end.length, 0);
          assert.ok(after.trim());
          const index = state.field(plugin.previewField).index;
          assert.ok(index.body[line.number - 2] && index.body[end.number]);
          assert.ok(index.spacing.has(line.number) && index.spacing.has(end.number));
        } else if (line.text.endsWith(">")) {
          assert.match(line.text, /^(?:[ \t]*>)+$/);
          assert.equal(end.text, line.text);
          assert.ok(before.startsWith(line.text) && (before === line.text + " " || before.slice(line.length).trim()));
          assert.ok(after.startsWith(line.text) && heading.test(after.slice(line.length)));
          assert.equal(value.spec.widget.className, "paperlive-block-space paperlive-space-heading paperlive-space-quoted");
        } else if (line.length) {
          assert.match(line.text, /^ {1,3}$/);
          assert.equal(end.length, 0);
          assert.equal(value.spec.widget.className, "paperlive-block-space paperlive-space-paragraph");
          assert.ok(before.trim());
          let next = end.number + 1;
          while (next <= state.doc.lines && !state.doc.line(next).length) next++;
          assert.ok(next <= state.doc.lines && state.doc.line(next).text.trim());
          assert.ok(!heading.test(before) && !heading.test(after));
        } else {
          assert.equal(end.length, 0);
          const edges = [before, after];
          const bareTable = after.includes("|") && end.number + 2 <= state.doc.lines &&
            /^[:| \t-]+$/.test(state.doc.line(end.number + 2).text);
          const indented = edges.some(text => /^(?: {4}| {0,3}\t)\s*\S/.test(text) && !item.test(text));
          // 单看行首空格无法区分深层列表中的引用和代码中的 >。独立解析整个父列表。
          let listQuote = false;
          if (indented && /^\s+>/.test(before) && item.test(after)) {
            parsed ??= markdown.parse(state.doc.toString(), {});
            listQuote = parsed.some(token => token.type === "blockquote_open" && token.level > 0 &&
              token.map[1] === line.number - 1);
          }
          const kind = bareTable || edges.some(text => /^ {0,3}\|.*\|\s*$/.test(text)) ? "table" :
            edges.some(text => /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(text)) ? "rule" :
            edges.some(text => heading.test(text)) ? "heading" :
            listQuote ? "list-quote" :
            indented || edges.some(text => /^ {0,3}(?:~{3,}|\x60{3,})/.test(text)) ? "code" :
            edges.every(text => item.test(text)) ? "list" : "paragraph";
          if (kind === "paragraph") assert.ok(edges.some(text => /^\s*>|^ {0,3}(?:!\[|<\/?[a-z])/i.test(text) || item.test(text)));
          assert.equal(value.spec.widget.className, "paperlive-block-space paperlive-space-" + kind);
        }
        positions.push(to);
      }
      const inList = value.spec.widget.lists > 0;
      if (inList) {
        // 列表下的引用允许制表符和超过三列的缩进。分隔行仍须与相邻行处于同一列表。
        const prefix = line.text.match(/^[ \t]+(?=>)/)?.[0];
        assert.ok(prefix && /^(?: {0,3}>[ \t]?)+[ \t]*$/.test(line.text.slice(prefix.length)));
        for (const number of [line.number - 1, line.number + 1]) {
          assert.ok(state.doc.line(number).text.startsWith(prefix + ">"));
        }
      } else {
        assert.ok(/^(?: {0,3}>[ \t]?)*[ \t]*$/.test(line.text));
      }
      const depth = line.text.split(">").length - 1;
      if (depth > 1) {
        assert.equal(value.spec.widget.depth, depth);
        for (const neighbor of [line.number - 1, line.number + 1]) {
          const prefix = state.doc.line(neighbor).text.match(/^[ >\t]*/)[0];
          assert.ok(prefix.split(">").length - 1 >= depth);
        }
      }
      previous = end.number;
      separators++;
      if (value.spec.reveal === "spacing") positions.push(from);
    });
    let active = state;
    for (const anchor of positions) {
      active = active.update({ selection: { anchor } }).state;
      active.facet(EditorView.decorations)[0].between(anchor, anchor, (from, to, value) => {
        assert.notEqual(value.spec.reveal, "spacing");
      });
    }
    assert.ok(active.doc === state.doc);
  }
  t.diagnostic(localNotes.length + " notes, " + separators + " separators");
});

if (localNotes?.length) test("existing underlines match inline Markdown without changing the source", async t => {
  const win = document.defaultView;
  win.requestAnimationFrame = callback => setImmediate(callback);
  win.cancelAnimationFrame = clearImmediate;
  let checked = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8");
    const samples = [...text.matchAll(/<u>([^<>\n]+)<\/u>/gi)]
      .map(match => match[1]).filter(value => /[*`]/.test(value) && !/[\[\]$]|:\/\/|^\s*(?:`{3,}|~{3,})/.test(value));
    if (!samples.length) continue;
    const root = document.body.appendChild(document.createElement("div"));
    const state = editor(text);
    const view = { dom: root, contentDOM: root, state };
    const preview = plugin.extension[0].create(view);
    try {
      const line = root.appendChild(document.createElement("div"));
      const embed = line.appendChild(document.createElement("span"));
      embed.className = "cm-html-embed";
      for (const value of samples) {
        const underline = embed.appendChild(document.createElement("u"));
        underline.textContent = value;
      }
      await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
      for (const [index, underline] of [...embed.children].entries()) {
        const expected = document.createElement("span");
        expected.innerHTML = markdown.renderInline(samples[index]);
        assert.ok(underline.textContent === expected.textContent, "Raw inline delimiters still visible");
        assert.ok(underline.innerHTML === expected.innerHTML, "Inline formatting differs");
        checked++;
      }
      // 从源码切回预览时，编辑器可能一次换掉整行。代码示例里的字面量须原样保留。
      const replacement = document.createElement("div");
      const html = replacement.appendChild(embed.cloneNode(false));
      const visible = html.appendChild(document.createElement("u"));
      const literal = html.appendChild(document.createElement("code")).appendChild(document.createElement("u"));
      visible.textContent = literal.textContent = samples[0];
      line.replaceWith(replacement);
      await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
      assert.ok(visible.innerHTML === markdown.renderInline(samples[0]), "Formatting lost after line replacement");
      assert.ok(literal.textContent === samples[0]);
      assert.ok(state.doc.toString() === text.replace(/\r\n?/g, "\n"));
    } finally {
      preview.destroy();
      root.remove();
    }
  }
  t.diagnostic(checked + " underlines checked");
});

// 用挂载的编辑器验证实际的键盘事件、段间距与撤销，不在测试里模拟换行实现。
function mountEditor(t, doc, preview = true, extension = plugin.extension, file = []) {
  const { history } = require("@codemirror/commands");
  const win = document.defaultView;
  // jsdom 不做布局。CodeMirror 的异步测量需要 Range API，实际折行和像素位置在浏览器中检查。
  win.Range.prototype.getClientRects ??= () => [];
  win.Range.prototype.getBoundingClientRect ??= () => new win.DOMRect();
  win.requestAnimationFrame = callback => setTimeout(callback, 16);
  win.cancelAnimationFrame = clearTimeout;
  const prior = { window: global.window, document: global.document, Window: global.Window, MutationObserver: global.MutationObserver };
  Object.assign(global, { window: win, document, Window: win.Window, MutationObserver: win.MutationObserver });
  const parent = document.body.appendChild(document.createElement("div"));
  parent.className = "markdown-source-view mod-cm6 is-live-preview";
  const view = new EditorView({ parent, doc, extensions: [history(), preview ? live : [], extension, file] });
  t.after(() => {
    view.destroy();
    parent.remove();
    Object.assign(global, prior);
  });
  return view;
}

function pressReturn(view, options = {}) {
  const event = new document.defaultView.KeyboardEvent("keydown", {
    key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...options,
  });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

// 从笔记摘取原有的整行，不在仓库中保存正文、文件名或路径。
if (localNotes?.length) test("existing quotes split, rejoin and keep structural keys native", async t => {
  const { undo, cursorCharBackward, cursorCharForward, deleteCharBackward } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line.startsWith(">")) continue;
      const start = /^> {0,2}(?=\p{Script=Han}{4})/u.exec(line);
      if (start && !lines[index - 1]?.startsWith(">") && !line.includes("|")) {
        samples.set(start[0].length, line);
      }
      if (/^> [-*+] \S/.test(line)) samples.set("list prefix", line);
      if (/^> #{1,6} \S/.test(line)) samples.set("heading", line);
      if (/^> \[!/.test(line) && /^> \S/.test(lines[index + 1])) {
        samples.set("callout", lines.slice(index, index + 2).join("\n"));
      }
      // 已有表格内的回车由宿主处理。单独一行表头的建表行为另测。
      if (/^> \|.*\|$/.test(line) && /^> \|[-: |]+\|$/.test(lines[index + 1]) && /^> \|.*\|$/.test(lines[index + 2])) {
        samples.set("table", lines.slice(index, index + 3).join("\n"));
      }
    }
  }
  if (!samples.size) return t.skip("No quoted text found");
  for (const [kind, doc] of samples) await t.test("quote " + kind, t => {
    const view = mountEditor(t, doc);
    const move = anchor => view.dispatch({ selection: { anchor } });
    move(doc.length);
    if (typeof kind === "string") {
      if (kind === "callout") assert.equal(view.contentDOM.querySelector(".paperlive-quote-prefix"), null);
      if (kind === "list prefix") move(2);
      assert.ok(!pressReturn(view) && !pressReturn(view, { shiftKey: true }));
      return;
    }
    move(0);
    assert.ok(!pressReturn(view));
    for (const anchor of [kind + 2, doc.length]) {
      for (const shiftKey of [false, true]) {
        move(anchor);
        assert.ok(pressReturn(view, { shiftKey }));
        const inserted = shiftKey ? "\n> " : "\n>\n> ";
        assert.ok(view.state.doc.toString() === doc.slice(0, anchor) + inserted + doc.slice(anchor));
        assert.equal(view.contentDOM.querySelectorAll(".paperlive-space-quoted").length, shiftKey ? 0 : 1);
        assert.ok(cursorCharBackward(view));
        assert.equal(view.state.selection.main.head, anchor);
        assert.ok(cursorCharForward(view));
        assert.equal(view.state.selection.main.head, anchor + inserted.length);
        assert.ok(deleteCharBackward(view));
        assert.ok(view.state.doc.toString() === doc);
        assert.ok(undo(view) && undo(view));
        assert.ok(view.state.doc.toString() === doc);
      }
    }
    move(doc.length);
    for (let count = 0; count < 3; count++) assert.ok(pressReturn(view, { shiftKey: true }));
    assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 4);
    const prefixes = view.contentDOM.querySelectorAll(".cm-line.paperlive-nested-quote .paperlive-quote-prefix");
    assert.deepEqual(Array.from(prefixes, span => span.textContent), [kind === 1 ? ">" : "> ", "> ", "> ", "> "]);
    for (const prefix of prefixes) assertInputBoundary(view, prefix);
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-space-quoted").length, 0);
  });
});

// 组合输入需要与透明标记分开。核对分隔节点既不占源码位置，也不引入可复制的字符。
function assertInputBoundary(view, prefix) {
  const boundary = prefix.nextElementSibling;
  assert.ok(boundary && boundary.contentEditable === "false" && boundary.getAttribute("aria-hidden") === "true");
  assert.equal(boundary.textContent, "");
  assert.equal(view.posAtDOM(boundary), view.posAtDOM(prefix) + prefix.textContent.length);
}

if (localNotes?.length) test("existing Python blocks distinguish builtins from methods without changing Prism or copied text", async t => {
  const prism = require("prismjs");
  require("prismjs/components/prism-python");
  let blocks = 0, functions = 0, methods = 0, ellipses = 0, accents = 0;
  for (const path of localNotes) {
    for (const block of markdown.parse(readFileSync(path, "utf8"), {})) {
      const language = block.info.trim().split(/\s+/, 1)[0].toLowerCase();
      if (block.type !== "fence" || !/^(py|python)$/.test(language) || !block.content.trim()) continue;
      blocks++;
      const root = document.createElement("div");
      const code = root.appendChild(document.createElement("pre")).appendChild(document.createElement("code"));
      code.className = "language-" + language;
      code.textContent = block.content;
      prism.highlightElement(code);
      const tokens = [...code.querySelectorAll(".token")];
      const classes = tokens.map(token => token.className);
      const context = { getSectionInfo: () => null };
      await plugin.process(root, context);
      const highlighted = code.innerHTML;
      await plugin.process(root, context);
      assert.ok(code.innerHTML === highlighted, "Reprocessing Python must preserve existing highlights");
      assert.ok(code.textContent === block.content);
      assert.ok(tokens.every((token, i) => code.contains(token) && token.className === classes[i]));
      for (const span of code.querySelectorAll("span[data-paperlive-python]:not(.token)")) {
        assert.ok(!span.closest(".token.string, .token.comment, .token.triple-quoted-string"));
        const kind = span.dataset.paperlivePython;
        if (kind === "receiver") assert.ok(/^(self|cls)$/.test(span.textContent));
        if (kind === "decorator") assert.ok(span.closest(".token.decorator") && span.textContent.startsWith("@"));
        if (kind === "number") assert.ok(/^\d*\.?\d+$/.test(span.textContent));
        if (kind === "symbol") assert.ok(/^[!%]$/.test(span.textContent));
        if (kind === "string-tail") {
          assert.ok(/^["']/.test(span.textContent));
          assert.ok(span.previousSibling.classList.contains("string") && span.nextSibling === null);
        }
        accents++;
      }
      for (const token of tokens) {
        if (!token.matches(".keyword, .builtin") || !/^(print|exec)$/.test(token.textContent)) continue;
        if (token.previousSibling?.textContent === ".") {
          assert.equal(token.dataset.paperlivePython, "property");
          methods++;
        } else {
          assert.equal(token.dataset.paperlivePython, "builtin");
          functions++;
        }
      }
      assert.equal(code.querySelector(".string[data-paperlive-python], .comment[data-paperlive-python]"), null);
      const dots = code.querySelectorAll('[data-paperlive-python="operator"]');
      assert.equal(dots.length % 3, 0);
      for (let i = 0; i < dots.length; i += 3) {
        assert.ok(dots[i].nextSibling === dots[i + 1] && dots[i + 1].nextSibling === dots[i + 2]);
        assert.ok([dots[i], dots[i + 1], dots[i + 2]].every(dot => dot.textContent === "."));
      }
      ellipses += dots.length / 3;
    }
  }
  t.diagnostic(blocks + " Python blocks, " + accents + " text highlights, " + functions + " builtin references, " +
    methods + " member references, " + ellipses + " ellipses");
});

if (localNotes?.length) test("reading keeps repeated spaces from existing paragraphs and list items without duplicating line breaks", async t => {
  const renderer = require("markdown-it")({ breaks: true });
  let runs = 0, blocks = 0;
  for (const path of localNotes) {
    const tokens = renderer.parse(readFileSync(path, "utf8"), {});
    for (const [i, token] of tokens.entries()) {
      const parent = tokens[i - 1];
      if (token.type !== "inline" || parent?.type !== "paragraph_open") continue;
      const spaces = token.children.filter(child => child.type === "text")
        .flatMap(child => child.content.match(/ {2,}/g) ?? []);
      if (!spaces.length) continue;
      const root = document.createElement("div");
      const block = root.appendChild(document.createElement(parent.hidden ? "li" : "p"));
      block.innerHTML = renderer.renderer.renderInline(token.children, renderer.options, {});
      const before = root.textContent;
      const breaks = root.querySelectorAll("br").length;
      const context = { getSectionInfo: () => null };
      await plugin.process(root, context);
      await plugin.process(root, context);
      const marked = root.querySelectorAll(".paperlive-spaces");
      assert.deepEqual(Array.from(marked, node => node.textContent), spaces);
      assert.equal(root.querySelectorAll("br").length, breaks);
      assert.ok(root.textContent === before);
      runs += spaces.length;
      blocks++;
    }
  }
  if (!runs) return t.skip("No repeated spaces inside paragraphs");
  t.diagnostic(runs + " runs in " + blocks + " paragraphs or list items");
});

if (localNotes?.length) test("existing heading gaps collapse without swallowing explicit returns", async t => {
  const { deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      if (!/^#{1,6} \S/.test(lines[i])) continue;
      let start = i - 1;
      while (start > 0 && !lines[start]) start--;
      const gap = i - start - 1;
      const kind = /^#{1,6} \S/.test(lines[start]) ? "heading" : /^\p{Script=Han}{3}/u.test(lines[start]) ? "body" : null;
      if (!kind || lines[start].includes("|") || gap > 4 || (kind === "heading" && gap !== 2)) continue;
      const key = kind + "-" + gap;
      if (!samples.has(key)) samples.set(key, { gap, kind, text: lines.slice(start, i + 1).join("\n") });
    }
  }
  if (!samples.size) return t.skip("No headings next to paragraphs or headings");
  for (const [name, { gap, kind, text }] of samples) await t.test(name, t => {
    const view = mountEditor(t, text);
    const count = () => view.contentDOM.querySelectorAll(".cm-line").length;
    assert.equal(count(), 2 + Math.max(0, Math.floor((gap - 1) / 2)));
    if (gap) assert.equal(view.contentDOM.querySelectorAll(".paperlive-space-heading").length, 1);
    for (let number = 2; number <= gap + 1; number++) {
      const anchor = view.state.doc.line(number).from;
      view.dispatch({ selection: { anchor } });
      if (gap === 2) assert.ok([...view.contentDOM.querySelectorAll(".paperlive-gap")].some(line => view.posAtDOM(line) === anchor));
    }
    view.dispatch({ selection: { anchor: view.state.doc.line(1).to } });
    assert.ok(view.state.doc.toString() === text);
    if (kind === "heading") return;
    for (const shiftKey of [false, true]) {
      const initial = count();
      assert.ok(pressReturn(view, { shiftKey }));
      const head = view.state.selection.main.head;
      assert.equal(view.state.doc.lineAt(head).number, shiftKey ? 2 : 3);
      view.dispatch({ selection: { anchor: 0 } });
      assert.ok(count() >= initial + 1);
      assert.ok(undo(view));
      assert.ok(view.state.doc.toString() === text);
      assert.ok(redo(view));
      view.dispatch({ selection: { anchor: head } });
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === text);
    }
  });
});

if (localNotes?.length) test("blank lines after headings and beside lists, quotes and rules use their block's spacing", async t => {
  const { deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    const blocks = markdown.parse(lines.join("\n"), {}).filter(token => token.map && token.level === 0);
    for (const [i, token] of blocks.entries()) {
      const start = token.map[0];
      if (token.type === "hr" && token.markup === "---" && lines[start - 1] === "" && lines[start + 1] === "" &&
          /^\p{Script=Han}/u.test(lines[start - 2]) && lines[start + 2]?.trim()) {
        samples.set("rule", lines.slice(start - 2, start + 3).join("\n"));
      }
      if (i === 0) continue;
      const before = blocks[i - 1].type;
      const pair = before + "/" + token.type;
      if (lines[start - 1] !== "" || !lines[start - 3]?.trim()) continue;
      if (pair === "paragraph_open/paragraph_open") {
        if (!/^ {1,3}$/.test(lines[start - 2]) || !/^\p{Script=Han}/u.test(lines[start - 3])) continue;
      } else if (lines[start - 2] !== "" || !["heading_open/paragraph_open", "heading_open/bullet_list_open",
        "paragraph_open/bullet_list_open", "bullet_list_open/paragraph_open", "blockquote_open/paragraph_open"].includes(pair)) continue;
      const first = lines[start - 3], last = lines[start];
      if (before === "heading_open" && !/^#{1,6} /.test(first)) continue;
      if (before === "bullet_list_open" && !/^[-*+] /.test(first)) continue;
      if (before === "blockquote_open" && !/^> /.test(first)) continue;
      if (token.type === "bullet_list_open" && !/^[-*+] /.test(last)) continue;
      if (token.type === "paragraph_open" && !/^\p{Script=Han}/u.test(last)) continue;
      if (!samples.has(pair)) samples.set(pair, lines.slice(start - 3, start + 1).join("\n"));
    }
  }
  if (!samples.size) return t.skip("No matching adjacent blocks");
  for (const [kind, text] of samples) await t.test(kind, t => {
    const view = mountEditor(t, text);
    const spaces = () => view.contentDOM.querySelectorAll(".paperlive-block-space");
    const move = anchor => view.dispatch({ selection: { anchor } });
    const rule = kind === "rule";
    assert.equal(spaces().length, rule ? 2 : 1);
    assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, rule ? 3 : 2);
    const gap = rule ? "rule" : kind.startsWith("heading") ? "heading" : "paragraph";
    for (const el of spaces()) assert.ok(el.classList.contains("paperlive-space-" + gap));
    for (const n of rule ? [2, 4] : [2, 3]) {
      const pos = view.state.doc.line(n).from;
      move(pos);
      assert.ok([...view.contentDOM.querySelectorAll(".paperlive-gap")].some(line => view.posAtDOM(line) === pos));
    }
    move(text.length);
    assert.equal(spaces().length, rule ? 2 : 1);
    assert.ok(view.state.doc.toString() === text);
    if (kind.endsWith("/paragraph_open")) {
      const start = view.state.doc.line(4).from;
      for (const shiftKey of [true, false]) {
        move(start);
        assert.ok(pressReturn(view, { shiftKey }));
        const head = view.state.selection.main.head;
        move(0);
        const rows = [...view.contentDOM.querySelectorAll(".cm-line")];
        assert.equal(rows.length, 3);
        assert.equal(view.posAtDOM(rows[1]), start);
        assert.equal(view.posAtDOM(rows[2]), head);
        assert.ok(undo(view));
        assert.ok(view.state.doc.toString() === text);
        assert.ok(redo(view));
        move(head);
        assert.ok(deleteCharBackward(view));
        assert.ok(view.state.doc.toString() === text);
      }
    }
  });
});

if (localNotes?.length) test("clicking paragraph and block gaps starts at the next visible text", async t => {
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (let i = 2; i < lines.length; i++) {
      const gap = lines[i - 1];
      if (gap !== "" && gap !== ">") continue;
      const prefix = /^(?:> )?(?:#{1,6} |[-*+] |\d+\. )?(?=\p{L})/u.exec(lines[i])?.[0];
      if (prefix == null) continue;
      const first = gap === "" && lines[i - 2] === "" ? i - 3 : i - 2;
      if (!/^(?:> )?\p{L}/u.test(lines[first] ?? "") || lines[first].includes("|") || lines[i].includes("|")) continue;
      const kind = (i - first === 3 ? "paired " : "") + (prefix || "paragraph");
      if (samples.has(kind)) continue;
      const text = lines.slice(first, i + 1).join("\n");
      const index = editor(text).field(plugin.previewField).index;
      if (index.spacing.size === i - first - 1) samples.set(kind, { text, width: prefix.length });
    }
  }
  if (!samples.size) return t.skip("No paragraphs with collapsed gaps");
  for (const [kind, { text, width }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, text);
    const { doc } = view.state;
    const expected = doc.line(doc.lines).from + width;
    const space = () => view.contentDOM.querySelector(".paperlive-paragraph-break, .paperlive-block-space");
    const click = shiftKey => {
      const target = space();
      const mouse = type => new document.defaultView.MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, detail: 1, shiftKey,
      });
      target.dispatchEvent(mouse("mousedown"));
      document.dispatchEvent(mouse("mouseup"));
    };
    click(false);
    assert.equal(view.state.selection.main.head, expected);
    assert.ok(view.state.selection.main.empty && space());
    view.dispatch({ selection: { anchor: 1 } });
    click(true);
    assert.equal(view.state.selection.main.anchor, 1);
    assert.equal(view.state.selection.main.head, expected);
    if (kind.includes("#")) assert.ok(!/^(?:> )?#{1,6} /.test(view.contentDOM.lastElementChild.textContent));
    assert.ok(view.state.doc === doc && space());
  });
});

if (localNotes?.length) test("typing or pressing Shift+Enter on a final empty line keeps the preceding visible row", async t => {
  const { cursorCharBackward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const tail = /(?:^|\n)((?:\p{L}[^\n|]*|[-*+] [^\n]*)?\n{3,})$/u.exec(text)?.[1];
    if (!tail) continue;
    const kind = tail.startsWith("\n") ? "empty" : /^\p{L}/u.test(tail) ? "paragraph" : "list";
    if (samples.has(kind)) continue;
    const state = editor(tail), index = state.field(plugin.previewField).index;
    if (index.body.at(-1) && !index.spacing.has(state.doc.lines - 1)) samples.set(kind, tail);
  }
  if (!samples.size) return t.skip("No adjacent writable blank lines at the end of an existing note");
  for (const [kind, text] of samples) await t.test(kind, async t => {
    const storage = new Map();
    async function open(doc) {
      const instance = new pluginModule.exports();
      instance.app = {
        loadLocalStorage: key => structuredClone(storage.get(key)),
        saveLocalStorage: (key, value) => storage.set(key, structuredClone(value)),
      };
      await instance.onload();
      return mountEditor(t, doc, true, instance.extension, fileInfo);
    }
    const view = await open(text), anchor = text.length;
    const rows = editor => editor.contentDOM.querySelectorAll(".cm-line").length;
    const initial = rows(view);
    // 先在没有任何手动换行记录的原文上直接输入，不能依赖后续按键留下的缓存。
    const fresh = editor(text);
    const typed = fresh.update({ changes: { from: anchor, insert: "z" }, userEvent: "input.type" }).state;
    assert.deepEqual([...typed.field(plugin.previewField).index.spacing], [...fresh.field(plugin.previewField).index.spacing]);
    view.dispatch({ selection: { anchor } });
    assert.ok(pressReturn(view, { shiftKey: true }));
    assert.equal(rows(view), initial + 1);
    assert.ok(undo(view));
    assert.equal(rows(view), initial);
    assert.ok(redo(view));
    assert.equal(rows(view), initial + 1);
    assert.ok(deleteCharBackward(view) && view.state.doc.toString() === text);
    assert.equal(rows(view), initial);
    for (const insert of ["z", "za", "zai", "在"]) {
      view.dispatch({ changes: { from: anchor, to: view.state.doc.length, insert },
        selection: { anchor: anchor + insert.length }, userEvent: "input.type.compose" });
      assert.equal(rows(view), initial);
    }
    const written = view.state.doc.toString();
    assert.ok(written === text + "在");
    view.destroy();
    const reopened = await open(written);
    assert.equal(rows(reopened), initial);
    reopened.dispatch({ selection: { anchor: written.length } });
    assert.ok(deleteCharBackward(reopened) && reopened.state.doc.toString() === text);
    assert.equal(rows(reopened), initial);
    assert.ok(cursorCharBackward(reopened));
    assert.equal(reopened.state.selection.main.head, anchor - 1);
  });
});

if (localNotes?.length) test("spacing at a scrolled viewport edge survives typing later in the document", t => {
  const cases = new Map([
    ["list", [/^[-*+] \S[^\n]*\n[-*+] \S[^\n]*$/m, "item"]],
    ["quoted list", [/^> [-*+] \p{L}[^\n]*\n> [-*+] \p{L}[^\n]*$/mu, "item"]],
    ["quoted numbers", [/^> 1\. \p{L}[^\n]*\n> 2\. \p{L}[^\n]*$/mu, "item"]],
    ["quoted heading", [/^> #{1,6} \S[^\n]*\n> \p{L}[^\n]*$/mu, "heading"]],
    ["text to list", [/^\p{L}[^\n|]*\n[-*+] \S[^\n]*$/mu, "paragraph"]],
    ["new list", [/^[-*+] \S[^\n]*\n1\. \p{L}[^\n]*$/mu, "paragraph"]],
    ["heading", [/^#{1,6} \S[^\n]*\n\p{L}[^\n|]*$/mu, "heading"]],
  ]);
  let checked = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    for (const [kind, [pattern, spacing]] of cases) {
      const match = pattern.exec(text);
      if (!match) continue;
      const state = editor(match[0]);
      const check = current => {
        const classes = [], start = current.doc.line(2).from;
        current.field(plugin.previewField).index.decorations.between(0, current.doc.length, (from, to, value) => {
          if (value.spec.class?.startsWith("paperlive-after-")) classes.push([from, value.spec.class]);
        });
        assert.deepEqual(classes, [[start, "paperlive-after-" + spacing]], kind);
      };
      check(state);
      check(state.update({ changes: { from: state.doc.length, insert: "z" }, userEvent: "input.type" }).state);
      cases.delete(kind);
      checked++;
    }
    if (!cases.size) break;
  }
  if (!checked) return t.skip("No consecutive blocks found");
  t.diagnostic(checked + " block transitions");
});

if (localNotes?.length) test("existing pairs of empty lines between paragraphs form one editable boundary", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const paragraphs = /^(\p{L}[^\n|]*)\n\n\n(\p{L}[^\n|]*)$/gmu;
    for (const pair of source.matchAll(paragraphs)) {
      const name = pair[1].includes("](") ? "link" : "plain";
      if (!samples.has(name)) samples.set(name, pair);
    }
    if (samples.size === 2) break;
  }
  if (!samples.size) return t.skip("No paragraphs separated by two empty lines");
  for (const [kind, [source, before, after]] of samples) await t.test(kind, t => {
    const view = mountEditor(t, source);
    const left = before.length, right = left + 3;
    const move = anchor => view.dispatch({ selection: { anchor } });
    const rows = () => view.contentDOM.querySelectorAll(".cm-line").length;
    const at = () => view.state.selection.main.head;
    assert.equal(rows(), 2);
    move(left);
    assert.ok(cursorCharForward(view));
    assert.equal(at(), right);
    assert.ok(cursorCharBackward(view));
    assert.equal(at(), left);
    for (const side of [left, right]) {
      for (const shiftKey of [false, true]) {
        move(side);
        assert.ok(pressReturn(view, { shiftKey }));
        assert.equal(at(), side + (shiftKey ? 1 : 2));
        assert.equal(rows(), 3);
        assert.ok(undo(view) && redo(view));
        assert.equal(rows(), 3);
        assert.ok(deleteCharBackward(view));
        assert.equal(at(), side);
        assert.ok(view.state.doc.toString() === source);
        assert.equal(rows(), 2);
      }
    }
    move(right);
    assert.ok(deleteCharBackward(view));
    assert.ok(view.state.doc.toString() === before + after);
    assert.ok(undo(view));
    assert.ok(view.state.doc.toString() === source);
  });
});

if (localNotes?.length) test("existing images, code and rules keep one gap and an editable paragraph on Enter", async t => {
  const { deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    const blocks = markdown.parse(lines.join("\n"), {}).filter(token => token.map && token.level === 0);
    const kind = (token, text) => {
      if (token.type === "hr") return "rule";
      if (token.type === "fence" && token.content.trim() && /^(?:py|python|text|sh|bash)?$/.test(token.info.trim())) return "code";
      if (token.type === "table_open") return "table";
      const closingTag = /^<\/(table|tip)>\s*$/i.exec(text);
      if (closingTag) return "html " + closingTag[1];
      if (token.type !== "paragraph_open") return;
      if (/^ {0,3}!\[.*\]\(.+\)\s*$/.test(text)) return "image";
      if (/^(?:\p{L}|\[[^\]]+\]\()[^|]*$/u.test(text)) return "text";
    };
    for (let i = 1; i < blocks.length; i++) {
      const left = blocks[i - 1], right = blocks[i];
      const gap = left.map[1], start = left.map[0];
      if (right.map[0] !== gap + 2 || lines[gap] || lines[gap + 1]) continue;
      const a = kind(left, lines[gap - 1]), b = kind(right, lines[gap + 2]);
      if (!a || !b || (a === "text" && b === "text")) continue;
      const name = a + " to " + b;
      if (!samples.has(name)) samples.set(name, { a, b, gap: gap - start + 1,
        source: lines.slice(start, right.map[1]).join("\n") });
    }
  }
  if (!samples.size) return t.skip("No matching blocks with two blank lines");
  for (const [name, { a, b, gap, source }] of samples) await t.test(name, t => {
    const view = mountEditor(t, source);
    const move = anchor => view.dispatch({ selection: { anchor } });
    const index = () => view.state.field(plugin.previewField).index;
    const kind = ["table", "rule", "code"].find(name => a === name || b === name) ?? "paragraph";
    // 长 HTML 表格的最后一行可能还没有进入视口。检查实际提供给编辑器的装饰。
    const spaces = () => {
      const result = [];
      const [visible] = view.state.facet(EditorView.decorations);
      visible.between(0, view.state.doc.length, (from, to, value) => {
        if (value.spec.widget?.className === "paperlive-block-space paperlive-space-" + kind) result.push([from, to]);
      });
      if (view.viewport.from === 0 && view.viewport.to === view.state.doc.length) {
        assert.equal(view.contentDOM.querySelectorAll(".paperlive-space-" + kind).length, result.length);
      }
      return result;
    };
    const doc = view.state.doc;
    assert.ok(index().spacing.has(gap) && index().spacing.has(gap + 1));
    assert.equal(spaces().length, 1);
    for (const number of [gap, gap + 1]) {
      move(doc.line(number).from);
      assert.equal(spaces().length, 0);
      move(0);
      assert.equal(spaces().length, 1);
    }
    assert.ok(doc === view.state.doc);
    if (a !== "text" && b !== "text") return;
    const anchor = a === "text" ? doc.line(gap - 1).to : doc.line(gap + 2).from;
    for (const shiftKey of [false, true]) {
      move(anchor);
      assert.ok(pressReturn(view, { shiftKey }));
      assert.ok(undo(view) && redo(view));
      const first = a === "text" ? gap + (shiftKey ? 1 : 2) : gap;
      assert.ok(index().spacing.has(first) && index().spacing.has(first + 1));
      assert.ok(!index().spacing.has(a === "text" ? first - 1 : first + 2));
      assert.equal(spaces().length, 1);
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === source);
      assert.equal(view.state.selection.main.head, anchor);
    }
  });
});

if (localNotes?.length) test("existing paragraphs retain one caret stop around an empty paragraph containing spaces", t => {
  let count = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    if (!/\n\n {1,3}\n {0,3}\n/.test(text)) continue;
    const lines = text.split("\n");
    const blocks = markdown.parse(text, {}).filter(token => token.level === 0 && token.map);
    const state = editor(text);
    const { spacing } = state.field(plugin.previewField).index;
    for (let i = 1; i < blocks.length; i++) {
      const first = blocks[i - 1].map[1];
      if (blocks[i].map[0] !== first + 3 || lines[first] || !/^ {1,3}$/.test(lines[first + 1]) ||
          !/^ {0,3}$/.test(lines[first + 2])) continue;
      assert.ok(spacing.has(first + 1) && !spacing.has(first + 2) && spacing.has(first + 3));
      const line = state.doc.line(first + 2);
      const active = state.update({ selection: { anchor: line.to } }).state;
      active.facet(EditorView.decorations)[0].between(line.from, line.to, (from, to, value) => {
        assert.ok(!value.spec.block);
      });
      assert.ok(active.doc === state.doc);
      count++;
    }
  }
  t.diagnostic(count + " empty paragraphs with residual spaces");
});

if (localNotes?.length) test("pipes in existing code spans stay editable while open-sided tables keep their own margins", t => {
  let code = 0, tables = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    if (!text.includes("|")) continue;
    const lines = text.split("\n");
    const state = editor(text);
    const index = state.field(plugin.previewField).index;
    for (const token of markdown.parse(text, {})) {
      if (token.level !== 0 || !token.map) continue;
      const [start, end] = token.map;
      if (token.type === "paragraph_open" && start + 1 === end &&
          /^\x60[^|\x60]+\|[^\x60]+\x60[^|]*$/.test(lines[start])) {
        assert.equal(index.body[start], 1);
        code++;
      }
      if (token.type !== "table_open" || lines[start].trimEnd().endsWith("|")) continue;
      for (const number of [start, end + 1]) {
        if (lines[number - 1] !== "" || number <= 1 || number >= lines.length) continue;
        const anchor = state.doc.line(number).from;
        let margin;
        index.decorations.between(anchor, anchor, (from, to, value) => {
          if (value.spec.reveal === "spacing") margin = value.spec.widget.className;
        });
        assert.equal(margin, "paperlive-block-space paperlive-space-table");
        tables++;
      }
    }
    assert.ok(state.doc.toString() === text);
  }
  t.diagnostic(code + " paragraphs with inline pipes, " + tables + " open-sided table margins");
});

if (localNotes?.length) test("paired list and quoted heading gaps keep new lines editable", async t => {
  const { deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const quote = /^> {1,2}\p{L}[^\n|]*\n>\n>\n> {1,3}#{1,6} [^\n]+/mu.exec(text);
    if (quote) samples.set("heading", quote[0]);
    const items = /^ {0,3}[-*+] \S.*\n\n\n {0,3}[-*+] \S.*/m.exec(text);
    if (items) samples.set("list", items[0]);
  }
  if (!samples.size) return t.skip("No paired list or quoted heading gaps found");
  for (const [kind, source] of samples) await t.test(kind, t => {
    const view = mountEditor(t, source);
    const count = () => view.contentDOM.querySelectorAll(".paperlive-space-" + kind).length;
    const move = anchor => view.dispatch({ selection: { anchor } });
    assert.equal(count(), 1);
    for (const number of [2, 3]) {
      move(view.state.doc.line(number).to);
      assert.equal(count(), 0);
      move(0);
      assert.equal(count(), 1);
    }
    if (kind !== "heading") return;
    const first = view.state.doc.line(1).to;
    for (const shiftKey of [true, false]) {
      move(first);
      assert.ok(pressReturn(view, { shiftKey }));
      const inserted = shiftKey ? "\n> " : "\n>\n> ";
      assert.ok(view.state.doc.toString() === source.slice(0, first) + inserted + source.slice(first));
      assert.equal(view.state.selection.main.head, first + inserted.length);
      assert.equal(count(), 1);
      assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 3);
      assert.ok(undo(view) && redo(view));
      assert.equal(count(), 1);
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === source);
    }
  });
});

if (localNotes?.length) test("Enter at a line start keeps the original line break before the new paragraph", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (let n = 1; n < lines.length; n++) {
      const prev = lines[n - 1], next = lines[n];
      if (!/^\p{Script=Han}{3}/u.test(prev) || prev.includes("|")) continue;
      const kind = next === "" ? "blank" : /^\p{Script=Han}{3}/u.test(next) && !next.includes("|") ? "text" : null;
      if (kind && !samples.has(kind)) samples.set(kind, { source: lines.slice(n - 1, n + 1).join("\n"), start: prev.length + 1 });
      if (samples.size === 2) break;
    }
    if (samples.size === 2) break;
  }
  if (!samples.size) return t.skip("No adjacent text lines found");
  for (const [kind, { source, start }] of samples) await t.test(kind, async t => {
    const storage = new Map();
    async function open(text) {
      const instance = new pluginModule.exports();
      instance.app = {
        loadLocalStorage: key => structuredClone(storage.get(key)),
        saveLocalStorage: (key, value) => storage.set(key, structuredClone(value)),
      };
      await instance.onload();
      return mountEditor(t, text, true, instance.extension, fileInfo);
    }
    const view = await open(source);
    view.dispatch({ selection: { anchor: start } });
    for (let count = 1; count <= 3; count++) {
      assert.ok(pressReturn(view));
      const end = start + count * 2;
      assert.equal(view.state.selection.main.head, end);
      assert.ok(cursorCharBackward(view));
      assert.equal(view.state.selection.main.head, end - 2);
      assert.ok(cursorCharForward(view));
      assert.equal(view.state.selection.main.head, end);
    }
    const written = view.state.doc.toString();
    view.destroy();
    const reopened = await open(written);
    reopened.dispatch({ selection: { anchor: start + 6 } });
    for (let count = 0; count < 3; count++) assert.ok(deleteCharBackward(reopened));
    assert.equal(reopened.state.selection.main.head, start);
    assert.ok(reopened.state.doc.toString() === source);
    assert.ok(undo(reopened));
    assert.ok(cursorCharBackward(reopened));
    assert.equal(reopened.state.selection.main.head, start + 4);
    assert.ok(redo(reopened));
    assert.ok(reopened.state.doc.toString() === source);
  });
});

if (localNotes?.length) test("Enter before an existing line break leaves a writable paragraph on both sides of undo", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const examples = new Map();
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    for (const part of markdown.parse(text, {})) {
      if (part.type !== "inline" || part.level !== 1 || !part.map) continue;
      const [start, end] = part.map;
      for (let i = start; i + 1 < end; i++) {
        if (!lines.slice(i, i + 2).every(line => /^\p{L}/u.test(line) && !line.includes("|"))) continue;
        const kind = lines[i].endsWith("  ") ? "hard break" : "soft break";
        if (!examples.has(kind)) examples.set(kind, [lines[i], lines[i + 1]]);
      }
    }
    if (examples.size === 2) break;
  }
  if (!examples.size) return t.skip("No consecutive lines of prose");
  for (const [kind, [left, right]] of examples) await t.test(kind, async t => {
    const storage = new Map();
    async function open(doc) {
      const instance = new pluginModule.exports();
      instance.app = {
        loadLocalStorage: key => structuredClone(storage.get(key)),
        saveLocalStorage: (key, value) => storage.set(key, structuredClone(value)),
      };
      await instance.onload();
      return mountEditor(t, doc, true, instance.extension, fileInfo);
    }
    const original = left + "\n" + right;
    const view = await open(original);
    const start = left.length;
    view.dispatch({ selection: { anchor: start } });
    assert.ok(pressReturn(view));
    const written = view.state.doc.toString();
    assert.ok(written === left + "\n\n\n" + right);
    const check = editor => {
      assert.equal(editor.contentDOM.querySelectorAll(".cm-line").length, 3);
      assert.equal(editor.state.selection.main.head, start + 2);
      assert.ok(cursorCharBackward(editor));
      assert.equal(editor.state.selection.main.head, start);
      assert.ok(cursorCharForward(editor));
      assert.equal(editor.state.selection.main.head, start + 2);
      assert.ok(cursorCharForward(editor));
      assert.equal(editor.state.selection.main.head, start + 3);
      assert.ok(cursorCharBackward(editor));
    };
    check(view);
    assert.ok(undo(view) && view.state.doc.toString() === original);
    assert.ok(redo(view));
    check(view);
    view.destroy();
    const reopened = await open(written);
    reopened.dispatch({ selection: { anchor: start + 2 } });
    check(reopened);
    for (const shiftKey of [true, false]) {
      assert.ok(pressReturn(reopened, { shiftKey }));
      assert.equal(reopened.state.selection.main.head, start + (shiftKey ? 3 : 4));
      assert.ok(deleteCharBackward(reopened));
      assert.ok(reopened.state.doc.toString() === written);
      check(reopened);
    }
    assert.ok(deleteCharBackward(reopened));
    assert.ok(reopened.state.doc.toString() === original);
    assert.equal(reopened.state.selection.main.head, start);
  });
});

if (localNotes?.length) test("splitting before a space keeps numbers, punctuation and list markers intact", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    for (const part of markdown.parse(text, {})) {
      if (part.type !== "inline" || part.level !== 1 || !part.map || part.map[1] !== part.map[0] + 1 ||
          part.children.some(child => child.type !== "text")) continue;
      const line = lines[part.map[0]];
      if (!/^\p{L}/u.test(line) || /[|<>\\]/.test(line)) continue;
      for (const match of line.matchAll(/(?<=\S) (?=\S)/g)) {
        const right = line.slice(match.index + 1);
        const kind = /^[+-] /.test(right) ? "list" : /^\d/.test(right) && !/^\d+[.)]\s/.test(right) ? "number" :
          /^\(/.test(right) ? "parenthesis" : /^→/.test(right) ? "arrow" : null;
        if (kind && !samples.has(kind)) samples.set(kind, { line, at: match.index });
      }
    }
    if (samples.size === 4) break;
  }
  if (!samples.size) return t.skip("No matching prose with internal spaces");
  for (const [kind, { line, at }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    view.dispatch({ selection: { anchor: at } });
    for (const shiftKey of [true, false]) {
      const insert = shiftKey ? "\n" : "\n\n";
      assert.ok(pressReturn(view, { shiftKey }));
      const check = () => {
        assert.ok(view.state.doc.toString() === line.slice(0, at) + insert + line.slice(at));
        assert.equal(view.state.selection.main.head, at + insert.length);
        const index = view.state.field(plugin.previewField).index;
        assert.equal(index.spacing.size, Number(!shiftKey));
        assert.equal(index.body[insert.length], Number(kind !== "list"));
        assert.ok(cursorCharBackward(view));
        assert.equal(view.state.selection.main.head, at);
        assert.ok(cursorCharForward(view));
        assert.equal(view.state.selection.main.head, at + insert.length);
      };
      check();
      assert.ok(undo(view) && view.state.doc.toString() === line && redo(view));
      check();
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === line);
      assert.equal(view.state.selection.main.head, at);
    }
  });
});

if (localNotes?.length) test("undo and redo preserve soft line stops in existing text and blockquotes", async t => {
  const { undo, redo, cursorCharBackward, cursorCharForward } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const prefix = /^(> )?(?=\p{Script=Han}{5})/u.exec(line);
      if (prefix && !line.includes("|")) samples.set(prefix[0], line);
      if (samples.size === 2) break;
    }
    if (samples.size === 2) break;
  }
  if (!samples.size) return t.skip("No plain paragraphs found");
  for (const [prefix, doc] of samples) await t.test(prefix ? "quote" : "body", t => {
    const view = mountEditor(t, doc);
    const anchor = prefix.length + 2;
    view.dispatch({ selection: { anchor } });
    const soft = () => assert.ok(pressReturn(view, { shiftKey: true }));
    const checkLines = () => {
      assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 3);
      assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break, .paperlive-block-space").length, 0);
      assert.ok(cursorCharBackward(view));
      assert.equal(view.state.selection.main.head, anchor + 1 + prefix.length);
      assert.ok(cursorCharForward(view));
    };
    soft();
    soft();
    const split = view.state.doc;
    checkLines();
    assert.ok(undo(view) && undo(view) && view.state.doc.toString() === doc);
    assert.ok(redo(view) && redo(view) && view.state.doc.eq(split));
    checkLines();
    // 删掉两次软换行再撤销，恢复相同的 Markdown 和原来的两个独立落点。
    view.dispatch({ changes: { from: anchor, to: view.state.selection.main.head }, userEvent: "delete.selection" });
    assert.ok(view.state.doc.toString() === doc);
    assert.ok(undo(view) && view.state.doc.eq(split));
    checkLines();
    assert.ok(redo(view) && view.state.doc.toString() === doc);
    assert.ok(pressReturn(view));
    assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 2);
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break, .paperlive-block-space").length, 1);
  });
});

if (localNotes?.length) test("reopening a note preserves ambiguous soft returns only for the original file and content", async t => {
  const examples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /^(> )?(?=\p{Script=Han}{6})/u.exec(line);
      if (match && !line.includes("|")) examples.set(match[1] ? "quote" : "body", line);
      if (examples.size === 2) break;
    }
    if (examples.size === 2) break;
  }
  if (!examples.size) return t.skip("No plain paragraphs found");
  for (const [kind, source] of examples) await t.test(kind, async t => {
    const storage = new Map();
    async function open(doc, path = "first.md", available = true) {
      const instance = new pluginModule.exports();
      instance.app = {
        loadLocalStorage: key => available ? structuredClone(storage.get(key)) : null,
        saveLocalStorage(key, value) {
          if (!available) throw new Error("Storage unavailable");
          storage.set(key, structuredClone(value));
        },
      };
      await instance.onload();
      const view = mountEditor(t, doc, true, instance.extension, fileInfo.init(() => ({ file: { path } })));
      return view;
    }
    const count = view => view.contentDOM.querySelectorAll(".cm-line").length;
    const view = await open(source);
    const anchor = (kind === "quote" ? 2 : 0) + 3;
    view.dispatch({ selection: { anchor } });
    assert.ok(pressReturn(view, { shiftKey: true }) && pressReturn(view, { shiftKey: true }));
    assert.equal(count(view), 3);
    const written = view.state.doc.toString();
    const prefix = kind === "quote" ? "> " : "";
    assert.ok(written === source.slice(0, anchor) + ("\n" + prefix).repeat(2) + source.slice(anchor));
    view.destroy();
    assert.equal(count(await open(written)), 3);
    assert.equal(count(await open(written, "second.md")), 2);
    // 外部编辑保留长度和换行位置，但替换原文后不能套用旧记录。
    const changed = written.slice(0, anchor) + written.slice(anchor, -2) + written.slice(-2).split("").reverse().join("");
    if (changed !== written) assert.equal(count(await open(changed)), 2);
    const serialized = JSON.stringify([...storage]);
    assert.ok(!serialized.includes("first.md") && !serialized.includes(source.slice(prefix.length, anchor)));
    const deferred = await open("");
    deferred.dispatch({ changes: { from: 0, insert: written } });
    assert.equal(count(deferred), 3);
    deferred.destroy();
    const offline = await open(source, "first.md", false);
    offline.dispatch({ selection: { anchor } });
    assert.ok(pressReturn(offline, { shiftKey: true }) && pressReturn(offline, { shiftKey: true }));
    assert.equal(count(offline), 3);
    assert.doesNotThrow(() => offline.destroy());
    // 同一位置删除软换行，再用普通回车分段，原来的缓存不能复活。
    const back = await open(written);
    back.dispatch({ changes: { from: anchor, to: anchor + written.length - source.length }, selection: { anchor } });
    assert.ok(pressReturn(back));
    const paragraph = back.state.doc.toString();
    back.destroy();
    assert.equal(count(await open(paragraph)), 2);
  });
});

if (localNotes?.length) test("paragraphs and blockquotes in existing lists use their own vertical spacing", t => {
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!/^(?:\d+\.|[*+-]) +\S/.test(lines[i])) continue;
      let end = i + 1;
      while (end < lines.length && /^(?: +\S.*|)$/.test(lines[end])) end++;
      if (end - i < 3 || end - i > 100) continue;
      const source = lines.slice(i, end).join("\n");
      const tokens = markdown.parse(source, {});
      const paragraphs = tokens.filter(token => token.type === "paragraph_open");
      if (!paragraphs.length || tokens.some(token => /^(?:fence|code_block|table_open)$/.test(token.type))) continue;
      for (let n = 1; n < paragraphs.length; n++) {
        const [start, gap] = paragraphs[n - 1].map;
        const next = paragraphs[n].map[0];
        if (next !== gap + 1) continue;
        const before = lines[i + start], after = lines[i + next];
        const quote = /^ +> +[\p{Script=Han}a-zA-Z]/u;
        const plain = /^ +[\p{Script=Han}a-zA-Z]/u;
        const isItem = /^(?:\d+\.|[*+-]) +\S/;
        let kind;
        if (isItem.test(before) && quote.test(after)) kind = "enter quote";
        if (quote.test(before) && quote.test(after) && /^ +> *$/.test(lines[i + gap])) kind = "in quote";
        if (quote.test(before) && plain.test(after)) kind = "leave quote";
        if (isItem.test(before) && plain.test(after)) kind = "continuation";
        if (kind && !samples.has(kind)) samples.set(kind, { source, gap });
      }
      if (samples.size === 4) break;
    }
    if (samples.size === 4) break;
  }
  if (!samples.size) return t.skip("No list with paragraphs or blockquotes found");
  for (const [kind, { source, gap }] of samples) {
    const state = editor(source);
    const line = state.doc.line(gap + 1);
    const classes = [];
    state.facet(EditorView.decorations)[0].between(line.from, line.to, (from, to, value) => {
      if (value.spec.reveal === "spacing") classes.push(value.spec.widget.className);
    });
    const expected = ["enter quote", "leave quote"].includes(kind) ? "list-quote" : "list";
    assert.ok(classes.some(value => value.split(" ").includes("paperlive-space-" + expected)), kind);
    assert.equal(classes.some(value => value.includes("paperlive-space-quoted")), kind === "in quote");
    assert.ok(state.doc.toString() === source);
  }
  t.diagnostic([...samples.keys()].join(", "));
});

if (localNotes?.length) test("list headings and explicit line breaks match the original blocks", t => {
  let headings = 0, breaks = 0, exclusions = 0;
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    if (!/\S  $|^[ \t]{4,}#+ /m.test(source)) continue;
    const lines = source.split("\n");
    const gaps = new Set(), hints = new Set();
    const state = editor(source);
    state.facet(EditorView.decorations)[0].between(0, state.doc.length, (from, to, value) => {
      const row = state.doc.lineAt(from).number - 1;
      if (value.spec.widget?.className?.includes("paperlive-space-heading")) gaps.add(row);
      if (value.spec.class === "paperlive-hard-break") {
        assert.equal(state.sliceDoc(from - 1, to), "  ");
        assert.equal(to, state.doc.line(row + 1).to);
        assert.equal(to - from, 1, "A token boundary between spaces must not split the hint");
        assert.ok(!hints.has(row));
        hints.add(row);
      }
    });
    let depth = 0, calloutEnd = 0;
    for (const token of markdown.parse(source, {})) {
      if (token.type === "list_item_open") depth++;
      if (token.type === "list_item_close") depth--;
      if (!token.map) continue;
      const [first, end] = token.map;
      if (token.type === "blockquote_open" && /^\s*>\s*\[!/.test(lines[first])) calloutEnd = end;
      if (first < calloutEnd || token.type === "fence") {
        for (let i = first; i < end; i++) {
          if (!lines[i].endsWith("  ")) continue;
          assert.ok(!hints.has(i));
          exclusions++;
        }
      } else if (token.type === "heading_open" && depth && /^[ \t]{4,}#+ /.test(lines[first])) {
        for (const i of [first - 1, end]) {
          if (lines[i]?.trim() || !lines[i - 1]?.trim() || !lines[i + 1]?.trim()) continue;
          assert.ok(gaps.has(i));
          headings++;
        }
      } else if (token.type === "inline" && token.children.some(child => child.type === "hardbreak")) {
        // 从独立解析器取段落范围，避免把分隔行、列表换项或围栏里的空格当成换行。
        for (let i = first; i < end - 1; i++) {
          if (!/\S  +$/.test(lines[i])) continue;
          assert.ok(hints.has(i));
          hints.delete(i);
          breaks++;
        }
      }
    }
    assert.equal(hints.size, 0, "Unexpected hard break outside a paragraph");
    assert.ok(state.doc.toString() === source);
  }
  t.diagnostic(headings + " list heading margins, " + breaks + " hard breaks, " + exclusions + " exclusions");
});

if (localNotes?.length) test("list soft breaks keep the original word space outside the hidden indent", t => {
  const { deleteCharBackward } = require("@codemirror/commands");
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /^((?:[-+*]|\d+\.) )\p{L}[\p{L}\p{N}]+(?= \p{L})/u.exec(line);
      if (!match || line.includes("|")) continue;
      const view = mountEditor(t, line);
      const anchor = match[0].length;
      view.dispatch({ selection: { anchor } });
      assert.ok(pressReturn(view, { shiftKey: true }));
      const caret = view.state.selection.main.head;
      const continuation = view.state.doc.line(2);
      assert.equal(caret - continuation.from, match[1].length);
      // 文档偏移正确时，DOM 选区仍可能被推到空格后。输入法沿用 DOM 的落点。
      const { node, offset } = view.domAtPos(caret, 1);
      assert.equal(view.posAtDOM(node, offset), caret);
      assert.ok(view.contentDOM.lastElementChild.textContent.startsWith(" "));
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === line);
      return;
    }
  }
  t.skip("No space between words in a list found");
});

if (localNotes?.length) test("task text starts after the checkbox at the parsed list depth", t => {
  let checked = 0;
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    if (!/^[ \t]*[-+*] \[[ xX]\] /m.test(source)) continue;
    const state = editor(source), { listRows, textStarts } = state.field(plugin.previewField).index;
    let level = 0;
    for (const token of markdown.parse(source, {})) {
      if (token.type === "list_item_close") level--;
      if (token.type !== "list_item_open") continue;
      level++;
      const line = state.doc.line(token.map[0] + 1);
      const prefix = /^[ \t]*[-+*] \[[ xX]\] (?=\p{L})/u.exec(line.text);
      if (!prefix || line.text.includes("|")) continue;
      const item = listRows.get(line.number);
      assert.ok(item?.task);
      assert.equal(item.level, level);
      assert.equal(textStarts[line.number - 1], line.from + prefix[0].length);
      checked++;
    }
  }
  if (!checked) return t.skip("No plain task text found");
  t.diagnostic(checked + " task items");
});

if (localNotes?.length) test("an unindented task continuation keeps its sibling and child markers", t => {
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const found = /^([-+*] )\[[ xX]\] \n\p{L}[\p{L} ]*\n[ \t]+[-+*] \[[ xX]\] .+$/mu.exec(text);
    if (!found) continue;
    const view = mountEditor(t, found[0]);
    const { from, to } = view.state.doc.line(2);
    view.dispatch({ selection: { anchor: to } });
    assert.equal(view.state.field(plugin.previewField).index.textStarts[1], from);
    assert.ok(pressReturn(view, { shiftKey: true }));
    assert.equal(view.state.doc.line(3).text, "  ");
    assert.ok(pressReturn(view));
    assert.equal(view.state.doc.line(3).text, found[1] + "[ ] ");
    assert.ok(!pressReturn(view));
    assert.ok(!pressReturn(view, { shiftKey: true }));
    assert.equal(view.state.field(plugin.previewField).index.listRows.get(4)?.level, 2);
    const { undo } = require("@codemirror/commands");
    assert.ok(undo(view) && undo(view));
    assert.ok(view.state.doc.toString() === found[0]);
    return;
  }
  t.skip("No unindented task continuation with a child found");
});

if (localNotes?.length) test("ordinary list soft breaks align, rejoin and continue without changing other items", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const lines = text.split("\n"), parents = [];
    for (const token of markdown.parse(text, {})) {
      if (token.type === "list_item_close") parents.pop();
      if (token.type !== "list_item_open") continue;
      const n = token.map[0];
      parents.push(n);
      const match = /^([ \t]*)([-*+]|\d+\.) (?=\p{L}|\[\p{L}|\[.\] |$)/u.exec(lines[n]);
      if (!match || n - parents[0] > 24 || lines[n].includes("|")) continue;
      const [lead, indent, marker] = match;
      const body = lines[n].slice(lead.length);
      const task = marker.length === 1 && /^\[([ xX])\] (?=\p{L})/u.exec(body);
      if (!task && /^\[[ xX]\] \S/.test(body)) continue;
      const kind = task ? (indent ? "nested " : "") + (task[1] === " " ? "open" : "checked") + " task" :
        !body ? "empty" : /^\[.\] /.test(body) ? "other task" : indent.includes("\t") ? "tab" :
        parents.length > 1 ? "nested" : marker === "9." ? "9 to 10" : marker.length > 1 ? "number" : "bullet";
      if (samples.has(kind)) continue;
      const before = lines.slice(parents[0], n + 1).join("\n");
      const after = n + 1 < lines.length ? "\n" + lines[n + 1] : "";
      samples.set(kind, { before, after, lead, body, task, level: parents.length });
    }
  }
  if (!samples.size) return t.skip("No list items found");
  for (const [kind, { before, after, lead, body, task, level }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, before + after);
    view.dispatch({ selection: { anchor: before.length } });
    const soft = () => pressReturn(view, { shiftKey: true });
    const same = inserted => assert.ok(view.state.doc.toString() === before + inserted + after);
    assert.ok(!pressReturn(view));
    assert.ok(!pressReturn(view, { shiftKey: true, isComposing: true }));
    if (kind === "other task" || kind === "empty") {
      assert.ok(!soft());
      return same("");
    }
    const padding = "\n" + lead.replace(/\S/g, " ");
    const sibling = "\n" + lead.replace(/\d+/, digits => String(Number(digits) + 1)) + (task ? "[ ] " : "");
    if (task) {
      const start = before.length - body.length + task[0].length;
      view.dispatch({ selection: { anchor: start - 1 } });
      assert.ok(!soft());
      same("");
      view.dispatch({ selection: { anchor: before.length } });
    }
    assert.ok(soft());
    same(padding);
    // 真实父项可能已经有续行。只检查这次换行创建的那一行。
    const row = Array.from(view.contentDOM.querySelectorAll(".paperlive-list-continuation"))
      .find(element => view.posAtDOM(element) === before.length + 1);
    assert.ok(row);
    assert.equal(row.style.getPropertyValue("--paperlive-list-depth"), String(level));
    assert.ok(cursorCharBackward(view));
    assert.equal(view.state.selection.main.head, before.length);
    assert.ok(cursorCharForward(view));
    assert.equal(view.state.selection.main.head, before.length + padding.length);
    assert.ok(soft());
    same(padding.repeat(2));
    assert.ok(deleteCharBackward(view));
    same(padding);
    assert.ok(deleteCharBackward(view));
    same("");
    assert.ok(soft());
    assert.ok(pressReturn(view));
    same(sibling);
    assert.ok(undo(view));
    same(padding);
    assert.ok(redo(view));
    same(sibling);
    assert.ok(undo(view));
    const insert = body.slice(task ? task[0].length : 0).match(/\p{L}/u)[0];
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
    assert.ok(pressReturn(view));
    same(padding + insert + sibling);
  });
});

if (localNotes?.length) test("quoted lists follow the nesting parsed from existing Markdown", t => {
  let items = 0, ordered = 0, children = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8");
    // 仅取笔记中连续的原始列表行。用独立的 Markdown 解析器核对实际层级。
    for (const block of text.matchAll(/(?:^>[ \t]+(?:[-+*]|\d+[.)])[ \t]+\S[^\n]*(?:\n|$)){2,}/gm)) {
      const state = editor(block[0]);
      const [decorations] = state.facet(EditorView.decorations);
      const levels = [];
      for (const token of markdown.parse(block[0], {})) {
        if (token.type === "ordered_list_open" || token.type === "bullet_list_open") levels.push(token.type);
        if (token.type === "ordered_list_close" || token.type === "bullet_list_close") levels.pop();
        if (token.type !== "list_item_open") continue;
        const line = state.doc.line(token.map[0] + 1);
        const classes = new Set();
        decorations.between(line.from, line.to, (from, to, value) => {
          for (const name of value.spec.class?.split(" ") ?? []) classes.add(name);
          if (value.spec.class === "typora-quote-list-marker") {
            assert.match(state.sliceDoc(from, to), /^[-+*]$/);
          }
        });
        const numbered = levels.at(-1) === "ordered_list_open";
        assert.ok(classes.has("paperlive-quote-level-" + Math.min(levels.length, 3)));
        assert.ok(classes.has(numbered ? "paperlive-quote-number" : "typora-quote-list-marker"));
        if (numbered) ordered++;
        if (levels.length > 1) children++;
        items++;
      }
      assert.ok(state.doc.toString() === block[0]);
    }
  }
  t.diagnostic(items + " quoted items, " + ordered + " ordered, " + children + " nested");
});

if (localNotes?.length) test("quoted lists continue at the same depth and keep soft breaks inside an item", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, undo, redo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const [number, line] of lines.entries()) {
      const match = /^((?:> ?)+)([ \t]*)([-*+]|\d+[.)]) (?=[\p{L}《][\p{L}])/u.exec(line);
      if (!match || line.includes("|") || !match[1].endsWith(" ")) continue;
      const [, quote, spaces, marker] = match;
      const parent = spaces && lines[number - 1]?.match(/^> ([-*+] )\S/);
      if (spaces && (!parent || !/^(?: {2}|\t)$/.test(spaces))) continue;
      const indent = quote + spaces + " ".repeat(marker.length + 1);
      const next = marker.length === 1 ? marker : (Number(marker.slice(0, -1)) + 1) + marker.at(-1);
      const kind = spaces === "\t" ? "tab-indented child" : parent ? "nested list" : quote.length > 2 ? "nested quote" :
        marker.length === 1 ? "bullet" : "number";
      const sample = {
        source: lines.slice(number - Number(Boolean(parent)), number + 1).join("\n"),
        prefix: quote + spaces + next + " ", indent, quote, parent: parent?.[1],
      };
      if (!samples.has(kind)) samples.set(kind, sample);
      if (lines[number + 1]?.startsWith(indent) && /^\p{L}{2}/u.test(lines[number + 1].slice(indent.length))) {
        samples.set("continuation", { ...sample, source: sample.source + "\n" + lines[number + 1] });
      }
    }
  }
  if (!samples.size) return t.skip("No quoted lists found");
  for (const [kind, sample] of samples) await t.test(kind, t => {
    const { source, prefix, indent, quote, parent } = sample;
    const view = mountEditor(t, source);
    assertInputBoundary(view, [...view.contentDOM.lastElementChild.querySelectorAll(".paperlive-list-padding")].at(-1));
    const anchor = source.length;
    view.dispatch({ selection: { anchor } });
    const same = expected => assert.ok(view.state.doc.toString() === expected);
    const soft = () => assert.ok(pressReturn(view, { shiftKey: true }));
    assert.ok(!pressReturn(view, { isComposing: true }));
    assert.ok(!pressReturn(view, { ctrlKey: true }));
    soft();
    same(source + "\n" + indent);
    const first = view.state.selection.main.head;
    assert.ok(view.contentDOM.lastElementChild.classList.contains("paperlive-quote-continuation"));
    soft();
    same(source + ("\n" + indent).repeat(2));
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-block-space").length, 0);
    // 模拟浏览器把行首的点击位置映射到隐藏的缩进前。上下键仍须落在正文起点。
    const second = view.state.selection.main.head;
    view.coordsAtPos = pos => {
      const top = view.state.doc.lineAt(pos).number * 25;
      return { top, bottom: top + 22, left: 49 };
    };
    view.posAndSideAtCoords = ({ y }) => ({ pos: view.state.doc.line(Math.floor(y / 25)).from, assoc: 1 });
    for (const [key, expected] of [["ArrowUp", first], ["ArrowDown", second]]) {
      const event = new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(event);
      assert.ok(event.defaultPrevented);
      assert.equal(view.state.selection.main.head, expected);
    }
    assert.ok(cursorCharBackward(view));
    assert.equal(view.state.selection.main.head, first);
    assert.ok(cursorCharForward(view) && deleteCharBackward(view) && deleteCharBackward(view));
    same(source);
    assert.ok(pressReturn(view));
    same(source + "\n" + prefix);
    assert.ok(undo(view));
    same(source);
    assert.ok(redo(view));
    same(source + "\n" + prefix);
    assert.ok(pressReturn(view));
    same(source + "\n" + quote + (parent ?? ""));
  });
});

if (localNotes?.length) test("ArrowUp from a wrapped quote lands on text instead of its hidden prefix", async t => {
  const { EditorSelection } = require("@codemirror/state");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      if (line.length < 55 || line.includes("|")) continue;
      const marker = /^(> )([-*+] |\d+[.] )(?=\p{L})/u.exec(line);
      const prior = /^(> )([-*+] |\d+[.] )(?=\p{L})/u.exec(lines[i - 1] ?? "");
      if (marker) {
        const kind = marker[2].length === 2 ? "bullet" : "number";
        samples.set(kind, { source: line, offset: marker[0].length });
      } else if (prior && line.startsWith("> " + " ".repeat(prior[2].length)) &&
                 /^\p{L}/u.test(line.slice(prior[0].length))) {
        samples.set("continuation", { source: lines[i - 1] + "\n" + line, offset: prior[0].length });
      }
      if (samples.size === 3) break;
    }
    if (samples.size === 3) break;
  }
  if (!samples.size) return t.skip("No long quoted items found");
  for (const [kind, { source, offset }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, source);
    const line = view.state.doc.line(view.state.doc.lines);
    const start = line.from + offset;
    const wrap = start + 15;
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(wrap, 1, undefined, 49)]) });
    // 同一个文档偏移可以对应上一视觉行的结尾或本行开头。
    view.coordsAtPos = (pos, side) => {
      const top = pos < line.from ? 0 : pos < wrap || (pos === wrap && side < 0) ? 25 : 50;
      return { top, bottom: top + 22, left: 49 };
    };
    const key = options => !view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent(
      "keydown", { key: "ArrowUp", bubbles: true, cancelable: true, ...options }));
    // 正常落在正文中的移动交给编辑器处理。
    view.moveVertically = () => EditorSelection.cursor(start + 2);
    assert.ok(!key());
    assert.equal(view.state.selection.main.head, wrap);
    // 实测命中点位于标记后的空格。续行中 CodeMirror 会进一步跨过整个原子范围。
    view.moveVertically = () => EditorSelection.cursor(kind === "continuation" ? line.from - 1 : start - 1);
    assert.ok(!key({ shiftKey: true }) && !key({ isComposing: true }));
    assert.ok(key());
    assert.equal(view.state.selection.main.head, start);
    assert.equal(view.state.selection.main.goalColumn, 49);
    assert.ok(view.state.doc.toString() === source);
  });
});

if (localNotes?.length) test("vertical moves keep heading and list prefixes out of the typing position", async t => {
  const { EditorSelection } = require("@codemirror/state");
  const { cursorCharBackward } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const lead = /^(> )?(#{1,6}|[-+*]|\d+[.)]) +(?=\p{L}{2})/u.exec(line);
      if (!lead || line.includes("|") || line.includes("![")) continue;
      const kind = (lead[1] ? "quoted " : "") + (lead[2][0] === "#" ? "heading" :
        lead[2].length > 1 ? "number" : "bullet");
      if (!samples.has(kind)) samples.set(kind, { line, width: lead[0].length });
    }
  }
  if (!samples.size) return t.skip("No headings or lists found");
  for (const [kind, { line, width }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    const move = (pos, userEvent = "select.keyboard") => view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(pos, -1, undefined, 11)]), userEvent,
    });
    const press = (key, options) => view.contentDOM.dispatchEvent(
      new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true, ...options }));
    for (const key of ["ArrowUp", "ArrowDown"]) {
      for (const pos of [0, width - 1, width + 1]) {
        move(width, "select.pointer");
        // jsdom 无法测量坐标，模拟编辑器在缩进、分隔空格和正文中的三个命中点。
        press(key);
        move(pos);
        const cursor = view.state.selection.main;
        assert.equal(cursor.head, Math.max(width, pos));
        assert.equal(cursor.goalColumn, 11);
        if (kind.endsWith("heading")) assert.ok(!view.contentDOM.textContent.startsWith(line.slice(0, width)));
      }
      move(width);
      assert.ok(cursorCharBackward(view));
      assert.equal(view.state.selection.main.head, width - 1);
      if (kind.endsWith("heading")) assert.ok(view.contentDOM.textContent.startsWith(line.slice(0, width)));
      const marker = line.startsWith("> ") ? 2 : 0;
      move(marker, "select.pointer");
      assert.equal(view.state.selection.main.head, marker);
      if (kind.endsWith("heading")) assert.ok(view.contentDOM.textContent.startsWith(line.slice(0, width)));
      move(width);
      press(key, { shiftKey: true });
      move(0);
      assert.equal(view.state.selection.main.head, 0);
    }
    assert.ok(view.state.doc.toString() === line);
  });
});

if (localNotes?.length) test("vertical arrows preserve the column between a paragraph and a formatted list", t => {
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const pair = /^([^\s>|#-][^\n|]{55,})\n\n[-+*] \*\*\p{L}{4,}\*\*[^\n]*/mu.exec(source);
    if (!pair || !editor(pair[0]).field(plugin.previewField).index.body[0]) continue;
    const view = mountEditor(t, pair[0]);
    const { doc } = view.state;
    const { index } = view.state.field(plugin.previewField);
    assert.ok(index.spacing.has(2));
    const first = doc.line(1), last = doc.line(3);
    const start = first.to - 5, target = index.textStarts[2] + 4;
    const key = (key, options) => !view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent(
      "keydown", { key, bubbles: true, cancelable: true, ...options }));
    // jsdom 没有行框。模拟正文的两行折行和下方的粗体列表，段间留白不能用来命中字符。
    view.contentDOM.getBoundingClientRect = () => ({ left: 100 });
    view.coordsAtPos = pos => {
      const top = pos >= last.from ? 63 : pos < start ? 0 : 25;
      return { top, bottom: top + 22, left: pos === target ? 178 : 160 };
    };
    const hits = [];
    view.posAndSideAtCoords = point => {
      hits.push(point);
      return { pos: point.y > 50 ? target : start, assoc: 1 };
    };
    assert.ok(!key("ArrowDown"));
    view.dispatch({ selection: { anchor: start } });
    assert.ok(!key("ArrowDown", { shiftKey: true }));
    assert.ok(!key("ArrowDown", { isComposing: true }));
    assert.ok(key("ArrowDown"));
    assert.equal(view.state.selection.main.head, target);
    assert.equal(view.state.selection.main.goalColumn, 60);
    assert.ok(key("ArrowUp"));
    assert.equal(view.state.selection.main.head, start);
    assert.deepEqual(hits.map(({ x, y }) => [x, y]), [[160, 74], [160, 36]]);
    assert.ok(view.state.doc.toString() === pair[0]);
    return;
  }
  t.skip("No paragraph before a bold list found");
});

if (localNotes?.length) test("ArrowUp skips a marker-only row above an existing long URL", t => {
  const { EditorSelection } = require("@codemirror/state");
  for (const path of localNotes) {
    const match = /^([-+*] .+)\n(\t[-+*] )https?:\/\/\S{60,}$/m.exec(readFileSync(path, "utf8").replace(/\r\n?/g, "\n"));
    if (!match) continue;
    const view = mountEditor(t, match[0]);
    const line = view.state.doc.line(2);
    const first = line.from + match[2].length;
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(first, 1, undefined, 0)]) });
    view.coordsAtPos = pos => {
      const top = pos < line.from ? 0 : pos < first ? 33 : 58;
      return { left: 55, top, bottom: top + 22 };
    };
    view.moveVertically = (cursor, down) => {
      assert.equal(cursor.head, line.from);
      assert.equal(down, false);
      return EditorSelection.cursor(0);
    };
    const event = new document.defaultView.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(event);
    assert.ok(event.defaultPrevented);
    assert.equal(view.state.selection.main.head, 2);
    assert.equal(view.state.selection.main.goalColumn, 0);
    assert.ok(view.state.doc.toString() === match[0]);
    return;
  }
  t.skip("No long URL in a nested list found");
});

if (localNotes?.length) test("Chinese punctuation stays with the final character without splitting the native code span", async t => {
  const { cursorCharForward, cursorCharBackward } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      if (!/^(?:> )?\p{Script=Han}/u.test(line) || line.includes("|") || line.split("`").length !== 3) continue;
      const match = /\x60([\w.]+)\x60[，。、；：！？]/.exec(line);
      if (!match) continue;
      const kind = line.startsWith(">") ? "quote" : match[1].length > 16 ? "long identifier" : "body";
      if (!samples.has(kind)) samples.set(kind, { line, match });
    }
    if (samples.size === 3) break;
  }
  if (!samples.size) return t.skip("No inline code followed by Chinese punctuation");
  for (const [kind, { line, match }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    const start = match.index;
    const end = start + match[1].length + 2;
    const syntax = Decoration.replace({});
    const hostCode = Decoration.set([
      syntax.range(start, start + 1),
      Decoration.mark({ class: "cm-inline-code" }).range(start + 1, end - 1),
      syntax.range(end - 1, end),
    ]);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(hostCode)) });
    const span = view.contentDOM.querySelector(".paperlive-code-punctuation");
    assert.equal(span.querySelectorAll(".cm-inline-code").length, 1);
    assert.ok(span.textContent === match[1] + line[end]);
    const body = span.querySelector(".cm-inline-code .paperlive-code-body");
    assert.ok((body?.textContent ?? "") === match[1].slice(0, -1));
    view.dispatch({ selection: { anchor: end } });
    assert.ok(cursorCharForward(view) && cursorCharBackward(view));
    assert.equal(view.state.selection.main.head, end);
    assert.ok(view.state.doc.toString() === line);
  });
});

if (localNotes?.length) test("inline equations wrap with both caret buffers and expose editable TeX on click", async t => {
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.includes("\\(") || line.includes("\\\\(") || line.includes("|")) continue;
      const kind = /^- /.test(line) ? "list" : /^\\\(/.test(line) ? "leading" :
        /^\p{L}/u.test(line) && line.indexOf("\\(") !== line.lastIndexOf("\\(") ? "paragraph" : null;
      if (kind && !samples.has(kind)) samples.set(kind, line);
    }
  }
  if (!samples.size) return t.skip("No inline equations");
  for (const [kind, line] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    // 实时阅览在非活动行隐藏反斜杠。公式和外层标记都必须比它优先。
    const escapes = [...line.matchAll(/\\(?=[()])/g)].map(match =>
      Decoration.replace({}).range(match.index, match.index + 1));
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(Decoration.set(escapes))) });
    const equations = widgets(view.state);
    assert.ok(equations.length);
    const runs = () => view.contentDOM.querySelectorAll(".paperlive-math-run");
    assert.equal(runs().length, equations.length);
    // 整段选中时展开公式会改变折行，鼠标拖动中的终点也会跟着错位。
    view.dispatch({ selection: { anchor: line.length, head: 0 }, userEvent: "select.pointer" });
    assert.equal(runs().length, equations.length);
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-formula-editor").length, equations.length);
    assert.ok(view.state.sliceDoc(0, line.length) === line);
    for (const [i, widget] of equations.entries()) {
      const run = runs()[i];
      const preview = run.querySelector(".paperlive-formula-editor");
      assert.ok(preview.previousSibling.classList.contains("cm-widgetBuffer"));
      assert.ok(preview.nextSibling.classList.contains("cm-widgetBuffer"));
      preview.dispatchEvent(new document.defaultView.MouseEvent("mousedown", { button: 0 }));
      assert.equal(view.state.selection.main.head, widget.formula.from + 2);
      assert.equal(runs().length, equations.length - 1);
      assert.ok(view.state.sliceDoc(widget.formula.from, widget.formula.to) === widget.source);
      view.dispatch({ selection: { anchor: widget.formula.to } });
      assert.equal(runs().length, equations.length);
    }
    assert.ok(view.state.doc.toString() === line);
  });
});

if (localNotes?.length) test("ordinary list numbers follow the first item at each depth in existing notes", t => {
  let checked = 0;
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    if (!/^[ \t]*\d+[.)] /m.test(source)) continue;
    const lines = source.split("\n"), counters = [], expected = new Map();
    for (const token of markdown.parse(source, {})) {
      if (token.type === "ordered_list_open") counters.push(Number(token.attrGet("start") ?? 1));
      if (token.type === "bullet_list_open") counters.push(null);
      if (token.type === "ordered_list_close" || token.type === "bullet_list_close") counters.pop();
      if (token.type !== "list_item_open" || counters.at(-1) == null) continue;
      const row = token.map[0], ordinal = counters[counters.length - 1]++;
      const match = /^[ \t]*(\d+)[.)][ \t]+(?!\[.\](?:\s|$))/.exec(lines[row]);
      if (!match) continue;
      checked++;
      if (match[1] !== String(ordinal)) expected.set(row, String(ordinal));
    }
    const state = editor(source), actual = new Map();
    state.field(plugin.previewField).index.decorations.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.reveal !== "ordinal" || value.spec.widget.quoted) return;
      // 句点和空格都要留给编辑器，尤其是刚按下回车还没有正文时。
      assert.match(state.sliceDoc(from, to), /^\d+$/);
      actual.set(state.doc.lineAt(from).number - 1, value.spec.widget.label);
    });
    assert.deepEqual(actual, expected);
  }
  if (!checked) return t.skip("No ordered list items");
  t.diagnostic(checked + " ordered list items");
});

if (localNotes?.length) test("ordinary list numbers survive deletion, undo and editing a repeated marker", t => {
  const { undo, redo } = require("@codemirror/commands");
  for (const path of localNotes) {
    const match = /^1\. \p{L}[^\n|]*\n1\. \p{L}[^\n|]*\n1\. \p{L}[^\n|]*$/mu.exec(
      readFileSync(path, "utf8").replace(/\r\n?/g, "\n"));
    if (!match) continue;
    const view = mountEditor(t, match[0]);
    const labels = () => Array.from(view.contentDOM.querySelectorAll(".paperlive-list-ordinal"), el => el.textContent);
    const second = view.state.doc.line(2);
    assert.deepEqual(labels(), ["2", "3"]);
    const marker = view.contentDOM.querySelector(".paperlive-list-ordinal");
    const click = options => marker.dispatchEvent(new document.defaultView.MouseEvent("mousedown",
      { button: 0, cancelable: true, ...options }));
    assert.ok(click({ shiftKey: true }) && click({ button: 2 }));
    assert.equal(click(), false);
    assert.equal(view.state.selection.main.anchor, second.from);
    assert.equal(view.state.selection.main.head, second.from + 1);
    assert.deepEqual(labels(), ["3"]);
    view.dispatch({ selection: { anchor: second.to } });
    assert.deepEqual(labels(), ["2", "3"]);
    view.dispatch({ changes: { from: second.from, to: second.to + 1 } });
    // 整行删除让光标落在下一行的首位，先显示原始数字，进入正文再显示顺序号。
    assert.equal(view.state.selection.main.head, second.from);
    assert.deepEqual(labels(), []);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    assert.deepEqual(labels(), ["2"]);
    assert.ok(undo(view));
    assert.deepEqual(labels(), ["2", "3"]);
    assert.ok(redo(view));
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    assert.deepEqual(labels(), ["2"]);
    assert.ok(undo(view) && view.state.doc.toString() === match[0]);
    // 第二项的源码仍写着 1，续行后按回车应接显示的 2，生成第 3 项。
    view.dispatch({ selection: { anchor: second.to } });
    assert.ok(pressReturn(view, { shiftKey: true }));
    assert.ok(pressReturn(view));
    assert.ok(view.state.doc.toString() === match[0].slice(0, second.to) + "\n3. " + match[0].slice(second.to));
    assert.deepEqual(labels(), ["2", "4"]);
    return;
  }
  t.skip("No repeated ordered list markers");
});

if (localNotes?.length) test("inserting a quoted number keeps later items sequential without rewriting them", t => {
  const { undo, redo } = require("@codemirror/commands");
  for (const path of localNotes) {
    const match = /^(> 1\. \p{L}[^\n|]*)\n> 2\. \p{L}[^\n|]*\n> 3\. \p{L}[^\n|]*$/mu.exec(readFileSync(path, "utf8"));
    if (!match) continue;
    const view = mountEditor(t, match[0]);
    const anchor = match[1].length;
    view.dispatch({ selection: { anchor } });
    assert.ok(pressReturn(view));
    const inserted = match[1] + "\n> 2. " + match[0].slice(anchor);
    const numbers = () => Array.from(view.contentDOM.querySelectorAll(".paperlive-quote-number"), el => el.textContent);
    assert.ok(view.state.doc.toString() === inserted);
    assert.deepEqual(numbers(), ["1.", "2.", "3.", "4."]);
    assert.ok(undo(view) && view.state.doc.toString() === match[0]);
    assert.deepEqual(numbers(), ["1.", "2.", "3."]);
    assert.ok(redo(view) && view.state.doc.toString() === inserted);
    // 光标进入序号后可编辑原始数字，移开后按列表顺序显示。
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 2 } });
    assert.equal(numbers()[2], "2.");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    assert.deepEqual(numbers(), ["1.", "2.", "3.", "4."]);
    assert.ok(pressReturn(view));
    assert.ok(view.state.doc.toString() === inserted + "\n> 5. ");
    return;
  }
  t.skip("No consecutive numbered items in a blockquote");
});

if (localNotes?.length) test("quoted list paragraphs retain their parent after a table or code block", t => {
  const found = new Set();
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8");
    if (!/^[\t ]*> +(?:\||\x60{3}|~{3})/m.test(source)) continue;
    const parents = [];
    let after, state;
    for (const token of markdown.parse(source, {})) {
      if (token.nesting < 0) parents.pop();
      const quote = parents.lastIndexOf("blockquote_open");
      if (token.type === "paragraph_open" && after && quote >= 0 && parents.at(-1) === "list_item_open") {
        const levels = parents.slice(quote + 1).filter(name => name === "list_item_open").length;
        if (levels && !found.has(after)) {
          state ??= editor(source);
          const number = token.map[0] + 1;
          const item = state.field(plugin.previewField).index.quotedItems.get(number);
          assert.equal(item?.level, levels);
          assert.equal(item.marker, null);
          found.add(after);
        }
      }
      after = token.type === "table_close" || token.type === "fence" ? token.type : null;
      if (token.nesting > 0) parents.push(token.type);
    }
  }
  if (!found.size) return t.skip("No quoted list paragraphs following a block");
  t.diagnostic(Array.from(found).join(", "));
});

if (localNotes?.length) test("a fence on the bullet line ends before the next editable quote", async t => {
  const { deleteCharBackward } = require("@codemirror/commands");
  let blocks = 0, quotes = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const marker = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\x60{3,}|~{3,})/m;
    if (!marker.test(text)) continue;
    const lines = text.split("\n");
    const tokens = markdown.parse(text, {});
    const index = editor(text).field(plugin.previewField).index;
    for (const token of tokens) {
      if (token.type !== "fence" || !token.level || !marker.test(lines[token.map[0]])) continue;
      const [first, end] = token.map;
      blocks++;
      for (let row = first; row < end; row++) {
        assert.ok(!index.body[row] && !index.quotedText[row] && !index.spacing.has(row + 1));
      }
      if (lines[end] !== "" || !/^> \*\*/.test(lines[end + 1]) || lines[end + 2] !== "") continue;
      assert.ok(index.spacing.has(end + 1) && index.spacing.has(end + 3));
      assert.equal(index.quotedText[end + 1], 2);
      // 保留父列表和下一条目的原文，单独截取引用会漏掉围栏向后吞行的问题。
      const parent = tokens.find(part => part.level === 0 && part.map && part.map[0] <= first && part.map[1] > first);
      const start = parent.map[0];
      const source = lines.slice(start, end + 4).join("\n");
      await t.test("following quote " + ++quotes, t => {
        const view = mountEditor(t, source);
        const doc = view.state.doc;
        view.dispatch({ selection: { anchor: doc.line(first - start + 2).to } });
        assert.ok(!pressReturn(view) && !pressReturn(view, { shiftKey: true }));
        const anchor = doc.line(end - start + 2).to;
        for (const shiftKey of [false, true]) {
          view.dispatch({ selection: { anchor } });
          assert.ok(pressReturn(view, { shiftKey }));
          const insert = shiftKey ? "\n> " : "\n>\n> ";
          assert.ok(view.state.doc.toString() === source.slice(0, anchor) + insert + source.slice(anchor));
          assert.ok(deleteCharBackward(view));
          assert.ok(view.state.doc.toString() === source);
          assert.equal(view.state.selection.main.head, anchor);
        }
      });
    }
  }
  t.diagnostic(blocks + " list fences, " + quotes + " following quotes");
});

if (localNotes?.length) test("quoted code follows the parent list and quote depth in existing notes", t => {
  let checked = 0, nested = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8");
    if (!/^[ \t]*>[^\n]*?(?:`{3}|~{3})/m.test(text)) continue;
    const state = editor(text);
    const blocks = new Map(widgets(state, "quoted-code").map(widget =>
      [state.doc.lineAt(widget.section.from).number, widget]));
    if (!blocks.size) continue;
    const parents = [];
    for (const token of markdown.parse(text, {})) {
      if (token.nesting > 0) parents.push(token.type);
      if (token.nesting < 0) parents.pop();
      if (token.type !== "fence" || !parents.includes("blockquote_open")) continue;
      const widget = blocks.get(token.map[0] + 1);
      if (!widget) continue; // Mermaid 等由宿主渲染。
      const lists = parents.slice(0, parents.indexOf("blockquote_open")).filter(type => type === "list_item_open").length;
      const inner = parents.slice(parents.indexOf("blockquote_open")).filter(type => type === "list_item_open").length;
      const depth = parents.filter(type => type === "blockquote_open").length;
      const block = widget.toDOM({ dom: document.body });
      assert.equal(block.style.getPropertyValue("--paperlive-outer-lists"), String(lists));
      assert.equal(block.style.getPropertyValue("--paperlive-inner-lists"), String(inner));
      assert.equal(block.style.getPropertyValue("--paperlive-quote-depth"), String(depth));
      // 列表缩进已在代码框外绘制一次。框内保留代码本身的缩进，点击仍回到原文位置。
      assert.ok(block.querySelector("code").textContent + "\n" === token.content);
      for (const row of widget.section.rows) {
        assert.ok(state.sliceDoc(row.at, state.doc.lineAt(row.at).to) === row.body);
      }
      if (lists) nested++;
      checked++;
    }
  }
  t.diagnostic(checked + " quoted code blocks, " + nested + " inside lists");
});

if (localNotes?.length) test("split quote prefixes and inline generic types keep the rest of an existing quote readable", t => {
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    const first = lines.findIndex(line => /^> {3,}[-+*] +<u>.*`[^`]*<\w+>[^`]*`.*<\/u>/i.test(line));
    if (first < 2 || !/^> {3,}[-+*] /.test(lines[first - 1])) continue;
    let end = first;
    while (/^>/.test(lines[end] ?? "")) end++;
    const doc = lines.slice(first - 2, end + 1).join("\n");
    const view = mountEditor(t, doc);
    const line = view.state.doc.line(2);
    const split = line.from + line.text.search(/[-+*]/);
    const generic = view.state.doc.line(3);
    const snippet = generic.text.match(/`([^`]*(<\w+>)[^`]*)`/);
    const open = generic.from + generic.text.indexOf(snippet[2], snippet.index);
    const close = open + snippet[2].length - 1;
    // 复现宿主拆分引用缩进、短横线和泛型尖括号的情况。
    const native = Decoration.set([
      Decoration.mark({ class: "cm-formatting-quote" }).range(line.from, split),
      Decoration.mark({ class: "cm-quote" }).range(split, line.to),
      Decoration.mark({ class: "cm-bracket" }).range(open, open + 1),
      Decoration.mark({ class: "cm-tag" }).range(open + 1, close),
      Decoration.mark({ class: "cm-bracket" }).range(close, close + 1),
    ]);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(native)) });
    const quoted = view.contentDOM.querySelector(".paperlive-quote-item:has(.cm-formatting-quote)");
    assert.equal(quoted.querySelectorAll(".typora-quote-list-marker").length, 1);
    const code = view.contentDOM.querySelector(".paperlive-recovered-quote .paperlive-underline .cm-inline-code");
    assert.equal(code?.querySelectorAll(".cm-bracket").length, 2);
    assert.ok(code?.textContent === snippet[1]);
    if (lines.slice(first, end).some(text => /\*\*.+?\*\*/.test(text))) {
      assert.ok(view.contentDOM.querySelector(".paperlive-recovered-quote .cm-strong"));
    }
    const [decorations] = view.state.facet(EditorView.decorations);
    const last = view.state.doc.line(view.state.doc.lines);
    decorations.between(last.from, last.to, (from, to, value) => {
      assert.ok(!value.spec.class?.includes("paperlive-recovered-quote"));
    });
    assert.ok(view.state.doc.toString() === doc);
    return;
  }
  t.skip("No quoted list with an underlined generic type found");
});

if (localNotes?.length) test("existing indented code is literal, loses only the structural indent and stays editable", t => {
  let blocks = 0, rows = 0;
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const expected = new Map();
    for (const token of markdown.parse(text, {})) {
      if (token.type !== "code_block" || token.level !== 0) continue;
      const [start, end] = token.map;
      const content = token.content.split("\n");
      for (let row = start; row < end; row++) {
        expected.set(row, { code: content[row - start], first: row === start, last: row === end - 1 });
      }
      blocks++;
    }
    const state = editor(text);
    const index = state.field(plugin.previewField).index;
    index.decorations.between(0, state.doc.length, (from, to, value) => {
      const line = state.doc.lineAt(from);
      if (value.spec.class?.includes("paperlive-indented-code")) {
        const row = expected.get(line.number - 1);
        assert.ok(row, "Unexpected code at line " + line.number);
        assert.equal(value.spec.class.includes("paperlive-code-first"), row.first);
        assert.equal(value.spec.class.includes("paperlive-code-last"), row.last);
        assert.ok(state.sliceDoc(index.textStarts[line.number - 1], line.to) === row.code);
        assert.equal(index.body[line.number - 1], 0);
        assert.ok(!index.spacing.has(line.number));
        expected.delete(line.number - 1);
        rows++;
      }
    });
    assert.equal(expected.size, 0);
    assert.ok(state.doc.toString() === text);
  }
  t.diagnostic(blocks + " indented blocks, " + rows + " literal rows");
});

if (localNotes?.length) test("vertical arrows cross ordinary code fences without stopping on separators", async t => {
  const pairs = new Map();
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
    const lines = text.split("\n");
    const blocks = markdown.parse(text, {}).filter(token => token.map && token.level === 0);
    const kind = token => {
      const [from, end] = token.map;
      if (token.type === "fence" && end - from >= 3 && end - from < 18 &&
          /^(?:py|python|java|bash|text|sh|sql)?$/.test(token.info.trim()) && lines[end - 1] === token.markup) return "code";
      if (token.type === "paragraph_open" && end === from + 1 && /^\p{L}/u.test(lines[from])) return "paragraph";
    };
    for (let i = 1; i < blocks.length; i++) {
      const left = blocks[i - 1], right = blocks[i];
      const a = kind(left), b = kind(right);
      if (!a || !b || (a !== "code" && b !== "code")) continue;
      const boundary = left.map[1], begin = left.map[0];
      if (right.map[0] !== boundary + 1 || lines[boundary] !== "") continue;
      const name = a + " to " + b;
      if (!pairs.has(name)) pairs.set(name, {
        a, b, gap: boundary - begin + 1, source: lines.slice(begin, right.map[1]).join("\n"),
      });
    }
    if (pairs.size === 3) break;
  }
  if (!pairs.size) return t.skip("No ordinary code blocks with adjacent paragraphs or code");
  for (const [name, { a, b, gap, source }] of pairs) await t.test(name, t => {
    const view = mountEditor(t, source);
    const { doc } = view.state;
    const index = view.state.field(plugin.previewField).index;
    assert.ok(index.spacing.has(gap));
    const left = gap - (a === "code" ? 2 : 1), right = gap + (b === "code" ? 2 : 1);
    const line = () => doc.lineAt(view.state.selection.main.head).number;
    const press = (key, options) => !view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent(
      "keydown", { key, bubbles: true, cancelable: true, ...options }));
    // 宿主在普通围栏行上添加这些类。嵌入式图表不提供这些文本行。
    const markers = [];
    const mark = (number, side) => markers.push(Decoration.line({
      class: "HyperMD-codeblock HyperMD-codeblock-" + side,
    }).range(doc.line(number).from));
    view.coordsAtPos = pos => {
      const top = doc.lineAt(pos).number * 23;
      return { left: 20, top, bottom: top + 22 };
    };
    view.posAndSideAtCoords = ({ y }) => ({ pos: doc.line(Math.floor(y / 23)).from, assoc: 1 });
    view.dispatch({ selection: { anchor: doc.line(left).from } });
    if (a === "code") assert.ok(!pressReturn(view));
    assert.ok(!press("ArrowDown"));
    if (a === "code") mark(gap - 1, "end");
    if (b === "code") mark(gap + 1, "begin");
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.decorations.of(Decoration.set(markers))) });
    assert.ok(!press("ArrowDown", { shiftKey: true }));
    assert.ok(!press("ArrowDown", { isComposing: true }));
    assert.ok(press("ArrowDown"));
    assert.equal(line(), right);
    assert.ok(press("ArrowUp"));
    assert.equal(line(), left);
    assert.ok(view.state.doc.toString() === source);
    if (b === "paragraph") {
      const { deleteCharBackward } = require("@codemirror/commands");
      for (const shiftKey of [false, true]) {
        view.dispatch({ selection: { anchor: doc.line(right).from } });
        assert.ok(pressReturn(view, { shiftKey }));
        const breaks = view.state.field(plugin.previewField).index.spacing;
        assert.ok(breaks.has(gap));
        assert.ok(!breaks.has(right));
        assert.equal(breaks.has(right + 1), !shiftKey);
        assert.ok(deleteCharBackward(view));
        assert.ok(view.state.doc.toString() === source);
      }
    }
  });
});

if (localNotes?.length) test("vertical arrows enter visible equations and quoted code in existing notes", async t => {
  const samples = new Map();
  for (const path of localNotes) {
    const state = editor(readFileSync(path, "utf8"));
    const { fences, spacing } = state.field(plugin.previewField).index;
    for (const [first, fence] of fences) {
      if (fence.step < 0) continue;
      let last = first + 1;
      while (last <= state.doc.lines && !fences.has(last)) last++;
      const before = first - (spacing.has(first - 1) ? 2 : 1);
      const after = last + (spacing.has(last + 1) ? 2 : 1);
      if (before < 1 || after > state.doc.lines || fences.has(before) || fences.has(after)) continue;
      const opening = state.doc.line(first).text;
      const kind = /[`~]{3}/.test(opening) ? "quoted code" : !opening.includes(">") ? "equation" :
        last > first + 2 ? "multi-line quoted equation" : "quoted equation";
      if (samples.has(kind) || [before, after].some(n => state.doc.line(n).text.includes("|"))) continue;
      const source = state.doc.sliceString(state.doc.line(before).from, state.doc.line(after).to);
      samples.set(kind, { source, first: first - before + 1, last: last - before + 1 });
    }
  }
  if (!samples.size) return t.skip("No standalone block between text lines");
  for (const [kind, { source, first, last }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, source);
    const { doc } = view.state;
    const cursor = () => doc.lineAt(view.state.selection.main.head).number;
    const place = number => view.dispatch({ selection: { anchor: doc.line(number).to } });
    const key = (key, options = {}) => !view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent(
      "keydown", { key, bubbles: true, cancelable: true, ...options }));
    // jsdom 没有排版，只模拟行坐标。方向键、源码展开、选区和间距走真实的编辑器扩展。
    view.coordsAtPos = pos => {
      const line = doc.lineAt(pos);
      return { top: 20 * line.number, bottom: 20 * line.number + 20, left: 8 * (pos - line.from) };
    };
    view.posAndSideAtCoords = ({ x, y }) => {
      const line = doc.line(Math.floor(y / 20));
      return { pos: Math.min(line.to, line.from + Math.round(x / 8)), assoc: 1 };
    };
    place(1);
    for (const options of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      assert.ok(!key("ArrowDown", options));
    }
    assert.equal(cursor(), 1);
    const equation = widgets(view.state, "quoted-math")[0]?.formula;
    assert.ok(key("ArrowDown"));
    assert.equal(cursor(), first + 1);
    if (equation) {
      const previews = widgets(view.state, "math-preview");
      assert.equal(previews.length, 1);
      assert.equal(previews[0].formula.tex, equation.tex);
      assert.equal(previews[0].formula.number, equation.number);
      assert.equal(view.contentDOM.querySelectorAll(".paperlive-quoted-math-end").length, Number(equation.native));
      // 外面的引用正文也有前缀。逐行核对公式内的标记，包括开始和结束围栏。
      for (let n = first; n <= last; n++) {
        const node = view.domAtPos(doc.line(n).from).node;
        const row = (node.nodeType === 3 ? node.parentElement : node).closest(".cm-line");
        assert.equal(row.querySelectorAll(".paperlive-quote-prefix").length, 1);
      }
    }
    assert.ok(!pressReturn(view) && !pressReturn(view, { shiftKey: true }));
    assert.ok(key("ArrowUp"));
    assert.equal(view.state.selection.main.head, doc.line(1).to);
    assert.equal(widgets(view.state, "math-preview").length, 0);
    assert.equal(view.contentDOM.querySelector(".paperlive-quoted-math-end"), null);
    place(doc.lines);
    assert.ok(key("ArrowUp"));
    assert.equal(cursor(), last - 1);
    assert.ok(key("ArrowDown"));
    assert.equal(view.state.selection.main.head, doc.length);
    assert.equal(view.state.doc.toString(), source);
  });
});

if (localNotes?.length) test("Enter creates a table from a standalone header copied from existing notes", async t => {
  const { undo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      const match = /^(> )?\|[^|]+\|[^|]+\|$/.exec(line);
      if (!match || !/^(?:> )?\|[-: |]+\|$/.test(lines[i + 1])) continue;
      samples.set(match[1] ? "quote" : "body", line);
    }
    if (samples.size === 2) break;
  }
  for (const [kind, header] of samples) await t.test(kind, async t => {
    const view = mountEditor(t, header);
    view.dispatch({ selection: { anchor: header.length - 1 } });
    assert.ok(!pressReturn(view));
    view.dispatch({ selection: { anchor: header.length } });
    for (const options of [{ shiftKey: true }, { metaKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      assert.ok(!pressReturn(view, options));
    }
    assert.ok(pressReturn(view));
    await new Promise(resolve => setImmediate(resolve));
    const doc = view.state.doc;
    assert.equal(doc.line(1).text, header);
    const prefix = header.slice(0, header.indexOf("|"));
    assert.equal(doc.line(2).text, prefix + "| --- | --- |");
    assert.equal(doc.line(3).text, prefix + "|   |   |");
    if (kind === "quote") {
      const cell = view.dom.querySelector("textarea.paperlive-cell-input");
      assert.equal(cell?.closest("tr").rowIndex, 1);
      assert.equal(cell?.closest("td").cellIndex, 0);
    } else {
      assert.equal(view.state.selection.main.head, doc.line(3).from + 2);
      assert.equal(widgets(view.state, "table").length, 0);
    }
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), header);
    assert.equal(document.querySelector(".paperlive-table-tools"), null);
  });
});

if (localNotes?.length) test("nested tables in existing notes keep keyboard navigation and row edits local", async t => {
  const { undo } = require("@codemirror/commands");
  const win = document.defaultView;
  const painted = () => new Promise(resolve => setImmediate(resolve));
  const samples = new Map();
  let total = 0;
  for (const path of localNotes) {
    const doc = readFileSync(path, "utf8");
    const state = editor(doc);
    for (const widget of widgets(state, "table")) {
      total++;
      const first = state.doc.lineAt(widget.start).number;
      const count = widget.markdown.split("\n").length;
      if (count < 4 || first < 3 || first + count >= state.doc.lines) continue;
      const kind = !widget.indent.depth ? "list table" : widget.indent.lists ? "nested quote" : "ordinary quote";
      if (samples.has(kind) || !/^\|[^|]+\|[^|]+\|/.test(widget.markdown)) continue;
      let from = first - 2;
      if (widget.indent.lists) {
        // 从顶层项开始保留完整的父列表。单独取出缩进表格时应按代码处理。
        while (from > 1 && !/^(?:[-*+]|\d+[.)])\s/.test(state.doc.line(from).text)) from--;
      }
      if (kind === "list table") {
        const isolated = state.doc.sliceString(widget.start, state.doc.line(first + count - 1).to);
        for (const sample of [isolated, widget.markdown]) {
          // 默认光标在首行。检查完整索引，避免误把因光标展开的表格当作原生表格。
          const { decorations } = editor(sample).field(plugin.previewField).index;
          decorations.between(0, sample.length, (from, to, decoration) => assert.notEqual(decoration.spec.reveal, "table"));
        }
      }
      const source = state.doc.sliceString(state.doc.line(from).from, state.doc.line(first + count + 1).to);
      samples.set(kind, { source, first: first - from + 1, count });
    }
  }
  t.diagnostic(total + " nested tables");
  if (!samples.size) return t.skip("No nested table with two body rows");
  for (const [kind, { source, first, count }] of samples) await t.test(kind, async t => {
    const view = mountEditor(t, source);
    // 父列表可能很长。将视口移到表格下方的正文，否则虚拟滚动不会挂载末尾的表格。
    view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    await painted();
    const findTable = () => [...view.contentDOM.querySelectorAll(".typora-quote-table")].find(container =>
      view.state.doc.lineAt(view.posAtDOM(container)).number === first)?.querySelector("table");
    const cell = () => view.contentDOM.querySelector("textarea.paperlive-cell-input");
    const open = (row, column) => findTable().rows[row].cells[column].dispatchEvent(
      new win.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    const key = (key, options = {}) => cell().dispatchEvent(
      new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...options }));
    const assertPosition = (row, column) => {
      assert.equal(cell()?.closest("tr").rowIndex, row);
      assert.equal(cell()?.closest("td,th").cellIndex, column);
    };
    const table = findTable();
    assert.equal(table?.rows.length, count - 1);
    if (kind === "list table") {
      const container = table.closest(".paperlive-list-table");
      assert.ok(container);
      assert.equal(container.style.getPropertyValue("--paperlive-quote-depth"), "0");
      const parents = markdown.parse(source, {}).filter(token =>
        token.type === "list_item_open" && token.map[0] < first - 1 && token.map[1] >= first + count - 1);
      assert.equal(container.style.getPropertyValue("--paperlive-outer-lists"), String(parents.length));
      const { spacing } = view.state.field(plugin.previewField).index;
      for (const number of [first - 1, first + count]) {
        if (number > 1 && number < view.state.doc.lines && !view.state.doc.line(number).text.trim()) {
          assert.ok(spacing.has(number));
        }
      }
    }
    const columns = table.rows[0].cells.length;
    open(1, 0);
    assert.ok(key("ArrowDown", { shiftKey: true }));
    assert.ok(key("Enter", { isComposing: true, metaKey: true }));
    key("ArrowDown");
    assertPosition(2, 0);
    key("ArrowUp");
    assertPosition(1, 0);
    cell().setSelectionRange(cell().value.length, cell().value.length);
    key("ArrowRight");
    assertPosition(1, 1);
    key("ArrowLeft");
    assertPosition(1, 0);
    key("Escape");
    assert.ok(view.state.doc.toString() === source);
    const tools = () => document.querySelector(".paperlive-table-tools");
    const button = action => tools().querySelector('[data-action="' + action + '"]');
    const revert = async () => {
      key("Escape");
      assert.equal(tools(), null);
      assert.ok(undo(view));
      await painted();
      assert.ok(view.state.doc.toString() === source);
    };
    open(0, 0);
    assert.ok(button("remove").disabled);
    key("Backspace", { ctrlKey: true, shiftKey: true });
    assert.ok(view.state.doc.toString() === source);
    key("Escape");
    open(1, 0);
    const oldLine = view.state.doc.line(first + 2).text;
    const originalValue = cell().value;
    cell().value += originalValue;
    const centered = button("center").getAttribute("aria-pressed") === "true";
    button("center").click();
    await painted();
    assertPosition(1, 0);
    assert.equal(cell().value, originalValue + originalValue);
    assert.equal(button("center").getAttribute("aria-pressed"), String(!centered));
    assert.notEqual(view.state.doc.line(first + 2).text, oldLine);
    await revert();
    open(1, 0);
    const before = view.state.doc;
    key("Backspace", { ctrlKey: true, shiftKey: true, isComposing: true });
    assert.ok(view.state.doc.eq(before));
    key("Backspace", { ctrlKey: true, shiftKey: true });
    await painted();
    assertPosition(1, 0);
    assert.equal(view.state.doc.line(first + 2).text, before.line(first + 3).text);
    assert.equal(view.state.doc.lines, before.lines - 1);
    await revert();
    open(1, 0);
    button("grid").click();
    const sizes = [...tools().querySelectorAll("input")];
    const setSize = (i, value) => {
      sizes[i].value = String(value);
      sizes[i].dispatchEvent(new win.Event("input"));
    };
    setSize(0, columns + 1);
    setSize(1, count + 1);
    button("resize").click();
    await painted();
    assert.equal(findTable().rows.length, count + 1);
    assert.equal(findTable().rows[0].cells.length, columns + 1);
    for (let i = first; i < first + count; i++) {
      assert.ok(view.state.doc.line(i).text.startsWith(before.line(i).text.trimEnd()));
    }
    await revert();
    open(1, 0);
    button("grid").click();
    tools().querySelectorAll('[data-action="tile"]')[6].click();
    button("resize").click();
    assert.ok(view.state.doc.eq(before));
    button("resize").click();
    await painted();
    assert.equal(findTable().rows.length, 2);
    assert.equal(findTable().rows[0].cells.length, 1);
    assert.ok(button("remove").disabled);
    await revert();
    // 刚调整表格之后，输入框没有自己的撤销历史。输入过文字后，优先使用输入框的撤销。
    view.dispatch({ effects: StateEffect.appendConfig.of(fileInfo.init(() => ({
      editor: { undo: () => undo(view) },
    }))) });
    await painted();
    open(1, 0);
    button("remove").click();
    await painted();
    assert.equal(findTable().rows.length, count - 2);
    assert.equal(key("z", { metaKey: true }), false);
    await painted();
    assert.ok(view.state.doc.toString() === source);
    open(1, 0);
    cell().dispatchEvent(new win.Event("input"));
    assert.equal(key("z", { metaKey: true }), true);
    key("Escape");
    assert.equal(tools(), null);
    // 表格仍取自原文。jsdom 只补充拖动需要的边界，分隔行和引用前缀均通过源码断言核对。
    const drag = (axis, cancel = false) => {
      const table = findTable();
      const height = table.rows.length * 30;
      const bounds = () => new win.DOMRect(0, 0, columns * 100, height);
      table.getBoundingClientRect = bounds;
      view.scrollDOM.getBoundingClientRect = bounds;
      const container = table.closest(".typora-quote-table");
      container.getBoundingClientRect = bounds;
      // jsdom 的合成事件没有系统指针，后续事件直接派发给捕获目标。
      container.setPointerCapture = () => {};
      for (const row of table.rows) {
        row.getBoundingClientRect = () => new win.DOMRect(0, row.rowIndex * 30, columns * 100, 30);
        for (const cell of row.cells) {
          cell.getBoundingClientRect = () => new win.DOMRect(cell.cellIndex * 100, row.rowIndex * 30, 100, 30);
        }
      }
      const pointer = (target, type, clientX, clientY) => target.dispatchEvent(new win.MouseEvent(
        type, { clientX, clientY, button: 0, cancelable: true, bubbles: true }));
      const byRow = axis === "row";
      const start = table.rows[byRow ? 1 : 0].cells[0];
      const end = byRow ? [8, height - 4] : [columns * 100 - 4, 10];
      pointer(start, "pointerdown", byRow ? 2 : 50, byRow ? 40 : 2);
      pointer(container, "pointermove", ...end);
      assert.ok(document.querySelector(".paperlive-table-drop:not([hidden])"));
      if (cancel) document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
      pointer(container, "pointerup", ...end);
      assert.equal(document.querySelector(".paperlive-table-drop"), null);
    };
    drag("row", true);
    assert.ok(view.state.doc.eq(before));
    drag("row");
    await painted();
    assert.equal(view.state.doc.line(first + count - 1).text, before.line(first + 2).text);
    assert.equal(view.state.doc.line(first + 1).text, before.line(first + 1).text);
    assert.ok(undo(view));
    await painted();
    assert.ok(view.state.doc.eq(before));
    open(1, 0);
    drag("column");
    await painted();
    assertPosition(1, columns - 1);
    for (let i = first; i < first + count; i++) {
      const parts = before.line(i).text.split(/(?<!\\)\|/);
      parts.splice(columns, 0, parts.splice(1, 1)[0]);
      assert.ok(view.state.doc.line(i).text === parts.join("|"));
    }
    await revert();
    // 用原表头和末行验证插入位置。整次操作（包括本格的改动）只需撤销一次。
    for (const header of [true, false]) {
      const row = header ? 0 : count - 2;
      open(row, columns - 1);
      if (header) cell().value += cell().value;
      if (header) key("Enter", { metaKey: true });
      else key("Tab");
      await painted();
      assertPosition(row + 1, header ? columns - 1 : 0);
      assert.equal(findTable().rows.length, count);
      const doc = view.state.doc;
      const prior = doc.line(first + row + 1).text;
      const added = doc.line(first + row + 2).text;
      assert.ok(added.startsWith(prior.slice(0, prior.indexOf("|")) + "|"));
      assert.equal(added.split("|").length, columns + 2);
      key("Escape");
      assert.ok(undo(view));
      await painted();
      assert.ok(view.state.doc.toString() === source);
    }
  });
});

if (localNotes?.length) test("Enter keeps the original quote depth and never joins different levels", t => {
  const { deleteCharBackward } = require("@codemirror/commands");
  for (const path of localNotes) {
    const text = readFileSync(path, "utf8");
    const match = /^> [^>\n]+?\n> *\n(> > )\p{Script=Han}{2}[^\n|]+$/mu.exec(text);
    if (!match) continue;
    const view = mountEditor(t, match[0]);
    const line = view.state.doc.line(3);
    const start = line.from + match[1].length;
    // 从内层引用首列回到外层，再向下进入较深的正文。命中前缀时仍保留原来的目标列。
    const { EditorSelection } = require("@codemirror/state");
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(start, 1, undefined, 19)]) });
    view.coordsAtPos = pos => ({ top: pos < line.from ? 0 : 38, bottom: pos < line.from ? 22 : 60, left: 38 });
    view.posAndSideAtCoords = point => ({ pos: point.y < 30 ? 1 : line.from + 2, assoc: 1 });
    for (const [key, position] of [["ArrowUp", 2], ["ArrowDown", start]]) {
      const event = new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      assert.ok(!view.contentDOM.dispatchEvent(event));
      assert.equal(view.state.selection.main.head, position);
      assert.equal(view.state.selection.main.goalColumn, 19);
    }
    for (const getRanges of view.state.facet(EditorView.atomicRanges)) {
      getRanges(view).between(start, start, from => assert.ok(from >= line.from));
    }
    const anchor = start + 1;
    for (const shiftKey of [false, true]) {
      view.dispatch({ selection: { anchor } });
      assert.ok(pressReturn(view, { shiftKey }));
      const insert = (shiftKey ? "" : "\n" + match[1].trimEnd()) + "\n" + match[1];
      assert.ok(view.state.doc.toString() === match[0].slice(0, anchor) + insert + match[0].slice(anchor));
      assert.equal(view.contentDOM.querySelectorAll(".paperlive-space-quoted.paperlive-nested-quote").length, shiftKey ? 0 : 1);
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === match[0]);
    }
    return;
  }
  t.skip("No nested quote paragraph found");
});

if (localNotes?.length) test("numbered citations in existing notes keep each link and open at its own source offset", async t => {
  let groups = 0, links = 0;
  for (const path of localNotes) {
    const source = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    if (!/\[\[\d+\]\(https?:/i.test(source)) continue;
    const view = mountEditor(t, source);
    const move = anchor => view.dispatch({ selection: { anchor }, scrollIntoView: true });
    const index = view.state.field(plugin.previewField).index;
    const references = [];
    index.decorations.between(0, source.length, (from, to, value) => {
      if (value.spec.reveal === "reference") references.push({ from, to });
    });
    const expected = [];
    for (const token of markdown.parse(source, {})) {
      if (token.type !== "inline") continue;
      for (const match of token.content.matchAll(/\[\[\d+\]\(https?:[^()\s]+\)(?:, \[\d+\]\(https?:[^()\s]+\))*\]/gi)) {
        expected.push(match[0]);
      }
    }
    assert.equal(references.length, expected.length);
    for (const [i, { from, to }] of references.entries()) {
      const raw = source.slice(from, to);
      assert.ok(raw === expected[i]);
      const rendered = document.createElement("div");
      rendered.innerHTML = markdown.renderInline(raw);
      const widget = () => [...view.contentDOM.querySelectorAll(".paperlive-references")].find(node =>
        view.posAtDOM(node, 0) === from);
      move(from);
      assert.ok(widget()?.textContent === rendered.textContent);
      for (const [j, link] of rendered.querySelectorAll("a").entries()) {
        const anchor = widget().querySelectorAll("a")[j];
        assert.ok(anchor.getAttribute("href") === link.getAttribute("href"));
        const offset = from + raw.indexOf("[" + link.textContent + "](") + 1;
        view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        view.dispatch({ selection: { anchor: offset }, userEvent: "select.keyboard" });
        assert.ok(widget(), "Vertical movement through a citation must keep the URL collapsed");
        move(from);
        anchor.click();
        assert.equal(view.state.selection.main.head, offset);
        assert.ok(!widget());
        move(to);
        assert.ok(widget());
        links++;
      }
      assert.ok(view.state.doc.toString() === source);
      groups++;
    }
  }
  if (!groups) return t.skip("No grouped numeric references");
  t.diagnostic(groups + " groups, " + links + " destinations");
});

if (localNotes?.length) test("vertical navigation keeps existing link targets collapsed until editing", async t => {
  const samples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /^(> )?(- )?\[([^\[\]\x60]+)\]\(([^\s()\x60|]+)\) *$/.exec(line);
      if (!match) continue;
      const type = match[4].startsWith("http") ? "web" : "local";
      samples.set([type, match[1] ? "quote" : "body", match[2] ? "list" : "text"].join(" "), match);
    }
  }
  if (!samples.size) return t.skip("No single-line Markdown link found");
  for (const [kind, [doc, quote = "", bullet = "", label]] of samples) await t.test(kind, t => {
    const view = mountEditor(t, doc);
    const at = doc.indexOf("[") + 2;
    const visible = () => view.contentDOM.textContent.trimEnd();
    // jsdom 没有排版引擎。用原文中链接的实际位置作为方向键命令的目标。
    for (const key of ["ArrowDown", "ArrowUp"]) {
      view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true }));
      view.dispatch({ selection: { anchor: at }, userEvent: "select" });
      assert.ok(visible() === quote + bullet + label);
      view.dispatch({ selection: { anchor: at + 1 }, userEvent: "select.pointer" });
      assert.ok(visible() === doc.trimEnd());
      assert.ok(view.state.doc.toString() === doc);
    }
  });
});

if (localNotes?.length) test("arrow keys fold the right destination on lines with code, headings and several links", async t => {
  const samples = new Map();
  for (const path of localNotes) {
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.includes("](") || line.includes("|") || line.includes("![")) continue;
      const tokens = markdown.parseInline(line, {})[0].children;
      const count = tokens.filter(token => token.type === "link_open").length;
      const links = [...line.matchAll(/\[([^\[\]]+)\]\((<[^<>]+>|[^\s()]+(?:\([^\s()]*\)[^\s()]*)?)\)/g)];
      if (!count || count !== links.length) continue;
      const prefix = /^(?:> *)?/.exec(line)[0];
      if (/^\s/.test(line.slice(prefix.length)) && !/^\s+[-+*] /.test(line)) continue;
      const code = tokens.some(token => token.type === "code_inline");
      const remember = name => {
        if (!samples.has(name)) samples.set(name, { line, links });
      };
      if (code && links.some(link => link[1].includes("\x60"))) remember("code inside label");
      if (code && links.every(link => !link[1].includes("\x60"))) remember("code beside label");
      if (code && count > 1 && prefix) remember("quoted links");
      if (/^#{1,6} /.test(line)) remember("heading");
      if (links.some(link => link[2].startsWith("<"))) remember("path with spaces");
      if (links.some(link => link[2].includes("("))) remember("parentheses in URL");
      if (samples.size === 6) break;
    }
    if (samples.size === 6) break;
  }
  if (!samples.size) return t.skip("No matching inline links in the selected notes");
  for (const [kind, { line, links }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    for (const link of links) {
      const anchor = link.index + 1;
      const end = link.index + link[0].length;
      const hidden = () => {
        const ranges = [];
        view.state.facet(EditorView.decorations)[0].between(link.index, end, (from, to, value) => {
          if (from >= link.index && to <= end && !value.spec.widget && from < to) ranges.push([from, to]);
        });
        return ranges;
      };
      for (const key of ["ArrowDown", "ArrowUp"]) {
        view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true }));
        view.dispatch({ selection: { anchor }, userEvent: "select.keyboard" });
        assert.deepEqual(hidden(), [[link.index, anchor], [anchor + link[1].length, end]]);
        view.dispatch({ selection: { anchor: anchor + 1 }, userEvent: "select.pointer" });
        assert.deepEqual(hidden(), []);
      }
      assert.ok(view.state.doc.toString() === line);
    }
  });
});

if (localNotes?.length) test("vertical navigation leaves images and literal brackets inside code alone", async t => {
  const samples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      if (!line.includes("](")) continue;
      const tokens = markdown.parseInline(line, {})[0].children;
      if (tokens.some(token => token.type === "link_open")) continue;
      if (tokens.some(token => token.type === "image")) samples.set("image", line);
      if (tokens.some(token => token.type === "code_inline" && token.content.includes("]("))) {
        samples.set("code", line);
      }
      if (samples.size === 2) break;
    }
    if (samples.size === 2) break;
  }
  if (!samples.size) return t.skip("No images or literal brackets in the selected notes");
  for (const [kind, line] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    const visible = view.contentDOM.textContent;
    const anchor = line.indexOf("](");
    view.contentDOM.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    view.dispatch({ selection: { anchor }, userEvent: "select.keyboard" });
    assert.ok(view.contentDOM.textContent === visible);
    assert.ok(view.state.doc.toString() === line);
  });
});

if (localNotes?.length) test("Chinese punctuation ends a bold label before plain text and another bold phrase", async t => {
  const { deleteCharBackward, undo, redo } = require("@codemirror/commands");
  let checked = 0;
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /^> - \*\*([^*]+：)\*\*(\p{Script=Han}[^*]+)\*\*([^*]+)\*\*[^*]*$/du.exec(line);
      if (!match) continue;
      const view = mountEditor(t, line);
      const verify = async (source, expected) => {
        const root = document.createElement("div");
        root.innerHTML = markdown.render(source);
        const context = { getSectionInfo: () => ({ text: source, lineStart: 0, lineEnd: source.split("\n").length - 1 }) };
        await plugin.process(root, context);
        await plugin.process(root, context);
        assert.ok(!root.textContent.includes("**"));
        const bold = root.querySelectorAll("strong");
        assert.equal(bold.length, expected.length);
        assert.ok(expected.every((text, i) => text === bold[i].textContent));
      };
      await verify(line, [match[1], match[3]]);
      assert.ok(view.contentDOM.querySelector(".paperlive-between-strong")?.textContent === match[2]);
      assert.ok(!view.contentDOM.textContent.includes("**"));
      for (const group of [1, 2, 3]) {
        if (match[group].length < 2) continue;
        const anchor = match.indices[group][0] + 1;
        for (const shiftKey of [false, true]) {
          view.dispatch({ selection: { anchor } });
          assert.ok(pressReturn(view, { shiftKey }));
          const expected = [match[1], match[3]];
          if (group !== 2) expected.splice(group === 1 ? 0 : 1, 1, match[group][0], match[group].slice(1));
          await verify(view.state.doc.toString(), expected);
          assert.ok(undo(view) && redo(view) && deleteCharBackward(view));
          assert.ok(view.state.doc.toString() === line);
          assert.equal(view.state.selection.main.head, anchor);
          checked++;
        }
      }
    }
  }
  if (!checked) return t.skip("No Chinese bold labels with adjoining text");
  t.diagnostic(checked + " label, text and phrase splits");
});

if (localNotes?.length) test("formatted text in existing notes splits and rejoins at the same caret", async t => {
  const { cursorCharBackward, cursorCharForward, deleteCharBackward, redo, undo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /(?<![\\*_\x60])(\*\*|\*|_|\x60{1,2})([\p{L}\p{N}]{4,})\1(?![*_\x60])/u.exec(line);
      if (!match || /[<\[|$]/.test(line)) continue;
      const prefix = /^> (?:- )?/.exec(line)?.[0] ?? "";
      const kind = (prefix.length > 2 ? "quoted list" : prefix ? "quote" : "body") + " " + match[1];
      if (samples.has(kind)) continue;
      const tokens = markdown.parse(line, {});
      const children = tokens.find(token => token.type === "inline")?.children;
      if (!children || children.some(token => token.nesting && token.markup !== match[1])) continue;
      if (!children.some(token => token.markup === match[1] && (token.nesting === 1 || token.type === "code_inline"))) continue;
      const index = editor(line).field(plugin.previewField).index;
      if (prefix.length > 2 ? !index.quotedItems.has(1) : prefix ? !index.quotedText[0] : !index.body[0]) continue;
      samples.set(kind, { line, prefix, marker: match[1], anchor: match.index + match[1].length + 2 });
    }
  }
  if (!samples.size) return t.skip("No paired inline markers in the selected notes");
  for (const [kind, { line, prefix, marker, anchor }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    const splits = () => view.state.field(plugin.previewField).index.formatSplits?.length ?? 0;
    for (const shiftKey of [false, true]) {
      view.dispatch({ selection: { anchor } });
      assert.ok(pressReturn(view, { shiftKey }));
      const gap = prefix.length > 2 ? "\n" + (shiftKey ? prefix.replace("-", " ") : prefix) :
        (shiftKey ? "" : "\n" + prefix.trim()) + "\n" + prefix;
      const insert = marker + gap + marker;
      const split = line.slice(0, anchor) + insert + line.slice(anchor);
      assert.ok(view.state.doc.toString() === split);
      assert.equal(view.state.selection.main.head, anchor + insert.length);
      assert.ok(undo(view));
      assert.ok(view.state.doc.toString() === line);
      assert.ok(redo(view));
      // 重建编辑器和手改其中一个标记都应取消自动合并。撤销手改则恢复。
      assert.equal(splits(), 1);
      assert.equal(editor(split).field(plugin.previewField).index.formatSplits, undefined);
      view.dispatch({ changes: { from: anchor, to: anchor + 1 } });
      assert.equal(splits(), 0);
      assert.ok(undo(view));
      assert.equal(splits(), 1);
      for (const second of [false, true]) {
        assert.ok(pressReturn(view, { shiftKey: second }));
        const next = view.state.doc.toString();
        const open = anchor + marker.length + gap.length;
        assert.ok(next.startsWith(split.slice(0, open)));
        assert.ok(next.endsWith(split.slice(open)));
        assert.ok(!next.slice(open, next.length - split.length + open).includes(marker));
        assert.ok(deleteCharBackward(view));
        assert.ok(view.state.doc.toString() === split);
        assert.equal(view.state.selection.main.head, anchor + insert.length);
      }
      assert.ok(cursorCharBackward(view));
      assert.equal(view.state.selection.main.head, anchor);
      assert.ok(cursorCharForward(view));
      assert.equal(view.state.selection.main.head, anchor + insert.length);
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === line);
      assert.equal(view.state.selection.main.head, anchor);
    }
  });
});

if (localNotes?.length) test("existing nested formatting survives breaks without styling identifiers or link targets", async t => {
  const { deleteCharBackward } = require("@codemirror/commands");
  const samples = new Map();
  const patterns = [
    ["underline with bold", /<u>[^<>*]*\*\*(\p{L}{2,})\*\*[^<>]*<\/u>/du, "**</u>", "<u>**"],
    ["bold with code", /\*\*[^*\x60]*\x60(\w{2,})\x60[^*]*\*\*/d, "\x60**", "**\x60"],
    ["italic with deletion", /(?<!\*)\*[^*\n]*<del>(\p{L}{2,})<\/del>[^*\n]*\*(?!\*)/du, "</del>*", "*<del>"],
    ["highlight with bold", /==\*\*(\p{L}{2,})[^*]*\*\*[^=]*==/du, "**==", "==**"],
    ["identifier", /\w+_([a-z]{2,})_\w+/di, "", ""],
    ["URL", /\[[^\]]+\]\(https?:\/\/[^\s)]*_([a-z]{2,})_[^\s)]*\)/di, "", ""],
  ];
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      for (const [kind, pattern, close, open] of patterns) {
        if (samples.has(kind) || (!close && /[*\x60<>]/.test(line))) continue;
        const match = pattern.exec(line);
        if (!match || !editor(line).field(plugin.previewField).index.body[0]) continue;
        const anchor = match.indices[1][0] + 1;
        samples.set(kind, { line, anchor, close, open });
      }
    }
  }
  if (!samples.size) return t.skip("No nested markers or literal underscores in the selected notes");
  for (const [kind, { line, anchor, close, open }] of samples) await t.test(kind, t => {
    const view = mountEditor(t, line);
    for (const shiftKey of [false, true]) {
      view.dispatch({ selection: { anchor } });
      assert.ok(pressReturn(view, { shiftKey }));
      const insert = close + (shiftKey ? "\n" : "\n\n") + open;
      assert.ok(view.state.doc.toString() === line.slice(0, anchor) + insert + line.slice(anchor));
      assert.ok(deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === line);
    }
  });
});

if (localNotes?.length) test("Enter inside an existing underline preserves the formatting on both sides", async t => {
  const { deleteCharBackward, undo } = require("@codemirror/commands");
  const samples = new Map();
  for (const path of localNotes) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /^(> (?: {0,3}[-*+] )?)?<u>\p{Script=Han}{4}[^<>|]*<\/u>/u.exec(line);
      if (match) samples.set(match[1] ?? "", line);
    }
  }
  if (!samples.size) return t.skip("No underlined paragraph found");
  for (const [prefix, doc] of samples) await t.test(prefix.length > 2 ? "quoted list" : prefix ? "quote" : "body", t => {
    const list = prefix.length > 2;
    const view = mountEditor(t, doc);
    const anchor = prefix.length + 5;
    for (const shiftKey of [false, true]) {
      view.dispatch({ selection: { anchor } });
      assert.ok(pressReturn(view, { shiftKey }));
      const gap = list ? "\n" + (shiftKey ? prefix.replace(/[-*+]/, " ") : prefix) :
        (shiftKey ? "" : "\n" + prefix.trim()) + "\n" + prefix;
      assert.ok(view.state.doc.toString() === doc.slice(0, anchor) + "</u>" + gap + "<u>" + doc.slice(anchor));
      assert.ok(list && !shiftKey ? undo(view) : deleteCharBackward(view));
      assert.ok(view.state.doc.toString() === doc);
      assert.equal(view.state.selection.main.head, anchor);
    }
  });
});

test("Enter splits a paragraph in one undo step, Shift+Enter keeps the same paragraph", t => {
  const { undo, redo, deleteCharBackward } = require("@codemirror/commands");
  const view = mountEditor(t, "甲乙");
  view.dispatch({ selection: { anchor: 1 } });
  assert.ok(pressReturn(view));
  assert.equal(view.state.doc.toString(), "甲\n\n乙");
  assert.equal(view.state.selection.main.head, 3);
  assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break").length, 1);
  assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 2);
  assert.ok(undo(view));
  assert.equal(view.state.doc.toString(), "甲乙");
  assert.ok(redo(view));
  assert.ok(deleteCharBackward(view));
  assert.equal(view.state.doc.toString(), "甲乙");
  assert.ok(pressReturn(view, { shiftKey: true }));
  assert.equal(view.state.doc.toString(), "甲\n乙");
  assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break").length, 0);
});

test("cursor motion crosses a paragraph separator in one step and keeps soft breaks editable", t => {
  const { cursorCharForward, cursorCharBackward } = require("@codemirror/commands");
  const view = mountEditor(t, "甲乙丙");
  view.dispatch({ selection: { anchor: 1 } });
  assert.ok(pressReturn(view, { shiftKey: true }));
  view.dispatch({ selection: { anchor: 3 } });
  assert.ok(pressReturn(view));
  assert.equal(view.state.doc.toString(), "甲\n乙\n\n丙");
  for (const expected of [3, 2, 1]) {
    assert.ok(cursorCharBackward(view));
    assert.equal(view.state.selection.main.head, expected);
  }
  for (const expected of [2, 3, 5]) {
    assert.ok(cursorCharForward(view));
    assert.equal(view.state.selection.main.head, expected);
  }
});

test("successive Enter presses each add one editable row with a single paragraph gap", t => {
  const view = mountEditor(t, "正文");
  view.dispatch({ selection: { anchor: 2 } });
  for (let count = 1; count <= 4; count++) {
    assert.ok(pressReturn(view));
    assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, count + 1);
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break").length, count);
    assert.equal(view.state.selection.main.head, view.state.doc.length);
  }
});

test("consecutive soft returns remain separate editable lines as text is inserted or deleted", t => {
  const view = mountEditor(t, "正文");
  view.dispatch({ selection: { anchor: 2 } });
  for (let i = 0; i < 3; i++) assert.ok(pressReturn(view, { shiftKey: true }));
  assert.equal(view.state.doc.toString(), "正文\n\n\n");
  assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 4);
  assert.ok(pressReturn(view));
  view.dispatch({ changes: { from: 0, insert: "前缀" } });
  assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 5);
  assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break").length, 1);
  view.dispatch({ changes: { from: 4, to: 7 } });
  assert.equal(view.state.doc.toString(), "前缀正文\n\n");
  assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 2);
});

test("blank rows beside lists, quotes and tables stay editable as the caret moves", t => {
  const { undo } = require("@codemirror/commands");
  const doc = ["- 甲", "", "- 乙", "", "> 引用", "", "| 标题 |", "| --- |", "| 内容 |", "", "正文"].join("\n");
  const view = mountEditor(t, doc);
  for (const number of [2, 4, 6, 10, 11]) {
    const anchor = view.state.doc.line(number).from;
    view.dispatch({ selection: { anchor } });
    const editable = view.contentDOM.querySelectorAll(".cm-line.paperlive-gap");
    assert.equal(editable.length, number === 11 ? 0 : 1);
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-block-space").length + editable.length, 4);
    assert.equal(view.contentDOM.querySelectorAll(".paperlive-paragraph-break").length, 0);
    if (number !== 11) {
      assert.equal(view.posAtDOM(editable[0]), anchor);
      view.dispatch(view.state.replaceSelection("甲"));
      assert.equal(view.state.doc.line(number).text, "甲");
      assert.ok(undo(view));
    }
    assert.equal(view.state.doc.toString(), doc);
  }
});

test("empty bullet markers and active numbers keep the trailing space inline for IME input", () => {
  // Obsidian 把真实空格和圆点放在同一层。若这里变成 Flex，空白匿名项会被丢弃，
  // 首字母可能落进透明的 .list-bullet。右对齐的编号也会跟着拼音向左移动。
  const { window } = new JSDOM('<div class="markdown-source-view mod-cm6 is-live-preview">' +
    '<div class="cm-line">' +
    '<span class="cm-formatting cm-formatting-list cm-formatting-list-ul">' +
    '<span class="list-bullet"></span> </span></div>' +
    '<div class="cm-line"><span class="cm-formatting cm-formatting-list cm-formatting-list-ol"></span></div></div>');
  try {
    const style = window.document.createElement("style");
    style.textContent = readFileSync(join(__dirname, "../theme.css"), "utf8");
    window.document.head.append(style);
    // jsdom 对未声明 display 的 span 返回空串。显式设置初始值，确保确实测试了主题的覆盖。
    style.sheet.insertRule("span { display: inline; }", 0);
    for (const marker of window.document.querySelectorAll(".cm-formatting-list")) {
      for (const active of ["cm-active", "cm-activeLine"]) {
        for (const depth of [1, 2, 4]) {
          marker.parentElement.className = "cm-line HyperMD-list-line HyperMD-list-line-" + depth + " " + active;
          assert.equal(window.getComputedStyle(marker).display, "inline");
        }
      }
    }
  } finally {
    window.close();
  }
});

if (localNotes?.length) test("active list numbers keep their width across 9, 10 and undo", t => {
  const { undo } = require("@codemirror/commands");
  for (const path of localNotes) {
    const sample = /^9\. \S[^\r\n]*\r?\n10\. \S[^\r\n]*/m.exec(readFileSync(path, "utf8"));
    if (!sample) continue;
    const view = mountEditor(t, sample[0]);
    const { from, to } = view.state.doc.line(2);
    const width = () => view.contentDOM.lastElementChild.style.getPropertyValue("--paperlive-number-width");
    view.dispatch({ selection: { anchor: to } });
    assert.equal(width(), "2ch");
    // 普通编号由宿主续写。刚生成的空项和有内容的项必须给编号留出相同宽度。
    assert.equal(pressReturn(view), false);
    view.dispatch({ changes: { from: from + 4, to } });
    assert.equal(width(), "2ch");
    view.dispatch({ changes: { from, to: from + 2, insert: "9" } });
    assert.equal(width(), "");
    assert.ok(undo(view));
    assert.equal(width(), "2ch");
    return;
  }
  t.skip("No adjacent single and double digit list items found");
});

test("Enter respects Markdown blocks, suggestions, composition and shortcuts", t => {
  const doc = [
    "---", "key: value", "---", "~~~", "example", "", "code", "~~~", "$$", "x", "$$",
    "> [!tip]", "> 提示", "- item", "1. item", "| a | b |", "| --- | --- |", "    indent", "正文",
  ].join("\n");
  const view = mountEditor(t, doc);
  for (let i = 1; i < view.state.doc.lines; i++) {
    view.dispatch({ selection: { anchor: view.state.doc.line(i).to } });
    assert.equal(pressReturn(view), false, "line " + i);
    const item = /^(?:-|\d+\.) /.test(view.state.doc.line(i).text);
    assert.equal(pressReturn(view, { shiftKey: true }), item, "Shift+Enter line " + i);
    if (item) {
      assert.ok(view.contentDOM.querySelector(".paperlive-list-continuation"));
      assert.ok(require("@codemirror/commands").undo(view));
    }
  }
  view.dispatch({ selection: { anchor: doc.length } });
  for (const key of ["ctrlKey", "metaKey", "altKey", "isComposing"]) {
    assert.equal(pressReturn(view, { [key]: true }), false, key);
  }
  const suggestion = document.body.appendChild(document.createElement("div"));
  suggestion.className = "suggestion-container";
  try { assert.equal(pressReturn(view), false); } finally { suggestion.remove(); }
  assert.equal(view.state.doc.toString(), doc);
});

test("source mode leaves paragraph breaks and keyboard behavior alone", t => {
  const view = mountEditor(t, "a\n\nb", false);
  assert.equal(pressReturn(view), false);
  assert.equal(view.contentDOM.querySelectorAll(".cm-line").length, 3);
});

test("inactive-line escape hiding cannot swallow the formula widget", () => {
  const state = editor("a \\(x\\) b");
  const escape = Decoration.set([Decoration.replace({}).range(2, 3)]);
  const visible = [];
  RangeSet.spans([escape, ...state.facet(EditorView.decorations)], 0, state.doc.length, {
    span() {},
    point(from, to, value) { visible.push([from, to, value.spec.reveal]); },
  });
  assert.deepEqual(visible, [[2, 7, "math"]]);
});

test("click only exposes the selected formula, and leaving restores edited TeX", () => {
  const doc = "在 \\(x\\) 和 \\(y\\) 之间。";
  let state = editor(doc);
  const dom = document.createElement("div");
  const first = widgets(state)[0].toDOM({
    dom, focus() {}, requestMeasure() {},
    dispatch: change => { state = state.update(change).state; },
  });
  dom.append(first);
  assert.equal(first.textContent, "x");
  first.dispatchEvent(new document.defaultView.MouseEvent("mousedown", { button: 0 }));
  assert.equal(state.doc.toString(), doc);
  assert.equal(widgets(state).length, 1);
  const from = state.selection.main.head;
  state = state.update({ changes: { from, to: from + 1, insert: "z" }, selection: { anchor: 0 } }).state;
  assert.deepEqual(widgets(state).map(widget => widget.formula.tex), ["z", "y"]);
  assert.equal(widgets(editor(doc, false)).length, 0);
});

test("code, frontmatter, native math, escaped delimiters, embeds and links stay literal", () => {
  const doc = [
    "---", "value: \\(x\\)", "---", "~~~", "\\(code\\)", "~~~",
    "`\\(x\\)`", "$\\(a\\)$", "\\\\(b\\\\)", "[[\\(c\\)]]",
    "![\\(d\\)](image.png)", "[link](foo\\(bar\\))", "(x)", "\\(unfinished",
    "> [!tip] 提示", "> \\(z\\)", "", "\\[", "f(x)=2x", "\\]",
  ].join("\n");
  const state = editor(doc);
  assert.deepEqual(widgets(state).map(widget => widget.formula.tex), ["z"]);
  assert.deepEqual(widgets(state, "block-math").map(widget => widget.formula.tex), ["f(x)=2x"]);
  assert.equal(widgets(editor("> |A|B|\n> |---|---|\n> |1|2|", true).update({
    changes: { from: 0, insert: "\n" }, selection: { anchor: 0 },
  }).state, "table").length, 1);
});

test("reading uses only the current section and preserves literal parentheses and emphasis", async () => {
  const paragraph = "普通 (x) 和 \\(x\\)，\\(f(x)\\)，其中 \\(w^*\\) 和 \\(b^*\\) 表示**最优参数**。";
  const text = "\\[ f(x)=wx+b \\]\n\n" + paragraph + "\n\n\\(y\\)";
  const element = document.createElement("div");
  element.innerHTML = markdown.render(paragraph);
  const context = { getSectionInfo: () => ({ text, lineStart: 2, lineEnd: 2 }) };
  await plugin.process(element, context);
  assert.equal(element.textContent.trim(), "普通 (x) 和 x，f(x)，其中 w^* 和 b^* 表示最优参数。");
  assert.equal(element.querySelector("strong").textContent, "最优参数");
  assert.equal(element.querySelectorAll("mjx-container").length, 4);
});

test("multiline quotes drop only the enclosing prefix, including inside aligned math", () => {
  const doc = [
    "intro", "> $$", "> \\begin{aligned}", "> a&=b\\\\", "> x&>0", "> \\end{aligned}", "> $$", ">",
    "> > \\[", "> > f(x)=x^2", "> > \\]", "", "$$", "y>1", "$$",
    "> $$", "outside the quote", "> $$", "", "> ~~~", "> $$", "> raw", "> $$", "> ~~~",
  ].join("\n");
  let state = editor(doc);
  const displayed = widgets(state, "quoted-math");
  assert.deepEqual(displayed.map(widget => widget.formula.tex),
    ["\\begin{aligned}\na&=b\\\\\nx&>0\n\\end{aligned}", "f(x)=x^2"]);
  assert.equal(widgets(state).length, 0);
  const preview = displayed[0].toDOM({
    dom: document.body, focus() {}, requestMeasure() {},
    dispatch: change => { state = state.update(change).state; },
  });
  preview.dispatchEvent(new document.defaultView.MouseEvent("mousedown", { button: 0 }));
  assert.equal(state.selection.main.head, doc.indexOf("\\begin"));
  assert.equal(widgets(state, "quoted-math").length, 1);
  assert.equal(state.doc.toString(), doc);
});

test("quoted cells preserve surrounding Markdown, allow Tab and Escape, and reject stale updates", async () => {
  const original = "intro\n> |A | B |\n> |---|---:|\n> | a\\|b  |  42  |\n\nend";
  const dom = document.createElement("div");
  const view = {
    dom, state: editor(original), focus() {},
    dispatch(change) { this.state = this.state.update(change).state; },
  };
  async function draw() {
    const table = widgets(view.state, "table")[0].toDOM(view);
    dom.replaceChildren(table);
    await new Promise(resolve => setImmediate(resolve));
  }
  const click = (index, altKey = false) => dom.querySelectorAll("td")[index]
    .dispatchEvent(new document.defaultView.MouseEvent("mousedown", { button: 0, bubbles: true, altKey }));
  const key = key => dom.querySelector("textarea.paperlive-cell-input")
    .dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true }));
  await draw();
  click(0);
  assert.equal(dom.querySelector("textarea.paperlive-cell-input").value, "a\\|b");
  dom.querySelector("textarea.paperlive-cell-input").value = "c|d";
  key("Tab");
  await draw();
  assert.equal(dom.querySelector("textarea.paperlive-cell-input").value, "42");
  dom.querySelector("textarea.paperlive-cell-input").value = "43";
  key("Escape");
  const edited = original.replace("a\\|b", "c\\|d");
  assert.equal(view.state.doc.toString(), edited);
  click(1);
  dom.querySelector("textarea.paperlive-cell-input").value = "44";
  view.dispatch({ changes: { from: 0, insert: "prefix" } });
  key("Enter");
  assert.equal(view.state.doc.toString(), "prefix" + edited);
  await draw();
  click(1, true);
  assert.equal(widgets(view.state, "table").length, 0);
});

test("only standalone equations get a document number, preserved across sections", async () => {
  const lines = [
    "text \\[y\\]", "", "~~~", "$$", "code", "$$", "~~~", "",
    "> $$", "> t>0", "> $$", "", "> \\[", "> a+b=c", "> \\]", "",
    "\\[", "c+d=e", "\\]", "", "$$", "x\\tag{A}", "$$",
  ];
  const text = lines.join("\n");
  const state = editor(text);
  assert.deepEqual(widgets(state, "quoted-math").map(widget => widget.formula.number), [1, 2]);
  assert.deepEqual(widgets(state, "block-math").map(widget => widget.formula.number), [3, undefined]);
  assert.equal(widgets(state)[0].formula.number, undefined);
  const root = document.createElement("div");
  for (const start of [12, 16]) {
    root.innerHTML = markdown.render(lines.slice(start, start + 3).join("\n"));
    await plugin.process(root, { getSectionInfo: () => ({ text, lineStart: start, lineEnd: start + 2 }) });
    assert.equal(root.querySelector(".paperlive-equation")?.dataset.paperliveNumber, start === 12 ? "2" : "3");
  }
});

test("native cells and callouts render without modifying the cell being edited", async () => {
  const text = ["|A|B|", "|---|---|", "|\\(x\\)|\\(y\\)|", "", "> [!tip] Try", "> \\(a+b\\)"].join("\n");
  const win = document.defaultView;
  const root = document.createElement("div");
  document.body.append(root);
  root.innerHTML = [
    '<div class="cm-table-widget"><table class="table-editor"><thead><tr><th>A</th><th>B</th></tr></thead>',
    '<tbody><tr><td><div class="table-cell-wrapper">(x)</div></td>',
    '<td><div class="table-cell-wrapper"><div class="cm-editor">(y)</div></div></td></tr></tbody></table></div>',
    '<div class="callout"><b>Try</b><p>(a+b)</p></div>',
  ].join("");
  win.requestAnimationFrame = callback => setImmediate(callback);
  win.cancelAnimationFrame = clearImmediate;
  const view = {
    dom: root, contentDOM: root, state: editor(text),
    posAtDOM: element => element.matches(".callout") ? text.indexOf("> [!tip]") : 0,
  };
  const preview = plugin.extension[0].create(view);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(root.querySelector(".callout mjx-container").textContent, "a+b");
    assert.equal(root.querySelector(".cm-editor").textContent, "(y)");
    assert.equal(root.querySelectorAll("td mjx-container").length, 1);
    root.querySelector(".cm-editor").replaceWith("(y)");
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    assert.equal(root.querySelectorAll("td mjx-container").length, 2);
    assert.equal(root.querySelectorAll(".callout mjx-container").length, 1);
  } finally {
    preview.destroy();
    root.remove();
  }
});

test("a mounted CodeMirror editor shows numbered math, editing and undo preserve the source", async t => {
  const { undo } = require("@codemirror/commands");
  const win = document.defaultView;
  const doc = [
    "intro", "", "> | 名称 | 说明 |", "> | --- | --- |", "> | x | 变量 |",
    "", "> $$", "> t>0", "> $$", "", "\\[", "f(x)=wx+b", "\\]", "", "end",
  ].join("\n");
  const view = mountEditor(t, doc);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...view.dom.querySelectorAll("[data-paperlive-number]")].map(el => el.dataset.paperliveNumber), ["1", "2"]);
  const cell = view.dom.querySelector(".typora-quote-table td");
  cell.dispatchEvent(new win.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
  const field = cell.querySelector("textarea.paperlive-cell-input");
  field.value = "z";
  field.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.equal(view.state.doc.toString(), doc.replace("| x |", "| z |"));
  assert.equal(undo(view), true);
  assert.equal(view.state.doc.toString(), doc);
  view.dispatch({ selection: { anchor: doc.indexOf("t>0") } });
  // 引用公式在编辑中也保留编号。只移除行首的引用符，比较运算符照常传给 MathJax。
  assert.deepEqual([...view.dom.querySelectorAll("[data-paperlive-number]")].map(el => el.dataset.paperliveNumber), ["1", "2"]);
  assert.equal(view.dom.querySelector('[data-paperlive-number="1"] mjx-container').textContent, "t>0");
  const position = doc.indexOf("wx+b");
  view.dispatch({ selection: { anchor: position } });
  const output = () => view.dom.querySelector('[data-paperlive-number="2"] mjx-container')?.textContent;
  assert.equal(output(), "f(x)=wx+b");
  assert.ok(view.contentDOM.textContent.includes("\\["));
  view.dispatch({ changes: { from: position, to: position + 1, insert: "3" } });
  assert.equal(output(), "f(x)=3x+b");
  view.dispatch({ selection: { anchor: 0 } });
  assert.equal(view.dom.querySelectorAll('[data-paperlive-number="2"]').length, 1);
  assert.equal(view.contentDOM.textContent.includes("\\["), false);
});

test("quoted fences show literal code, never swallow another quote, and open on the clicked row", () => {
  const text = [
    "intro", "> ~~~~", ">   a < b && d > 3", "> > 0", "> ~~~", "> \\(x\\)", "> ~~~~", "",
    "> > ~~~", "> >   second", "> > ~~~", "> \\(y\\)", "", "> ~~~", "> missing end", "",
    "outside \\(z\\)", "",
  ].join("\n");
  let state = editor(text);
  const blocks = widgets(state, "quoted-code");
  assert.equal(blocks.length, 2);
  const view = { dom: document.body, dispatch: change => { state = state.update(change).state; }, focus() {} };
  const rendered = blocks[0].toDOM(view);
  assert.equal(rendered.querySelector("code").textContent, "  a < b && d > 3\n> 0\n~~~\n\\(x\\)");
  assert.equal(blocks[1].toDOM(view).querySelector("code").textContent, "  second");
  assert.deepEqual(widgets(state).map(widget => widget.formula.tex), ["y", "z"]);
  rendered.querySelectorAll(".paperlive-code-row")[1].dispatchEvent(
    new document.defaultView.MouseEvent("mousedown", { button: 0, bubbles: true }));
  assert.equal(state.selection.main.head, text.indexOf("> 0"));
  assert.equal(widgets(state, "quoted-code").length, 1);
  assert.equal(state.doc.toString(), text);
  state = state.update({ selection: { anchor: text.length } }).state;
  assert.equal(widgets(state, "quoted-code").length, 2);
});

test("editing a multi-line bracket formula keeps its live output visible without duplicating native previews", () => {
  const doc = "a\n\n\\[\na+b\n\\]\n\n$$\nx+y\n$$\n";
  let state = editor(doc);
  const cursor = doc.indexOf("a+b");
  state = state.update({ selection: { anchor: cursor + 1 } }).state;
  assert.equal(widgets(state, "block-math").length, 1);
  assert.deepEqual(widgets(state, "math-preview").map(widget => widget.formula.tex), ["a+b"]);
  state = state.update({ changes: { from: cursor, to: cursor + 1, insert: "c" } }).state;
  assert.deepEqual(widgets(state, "math-preview").map(widget => widget.formula.tex), ["c+b"]);
  state = state.update({ selection: { anchor: doc.indexOf("x+y") } }).state;
  assert.equal(widgets(state, "math-preview").length, 0);
  state = state.update({ selection: { anchor: 0, head: doc.length } }).state;
  assert.equal(widgets(state, "math-preview").length, 0);
});

test("only standalone images are centered, including sized embeds and filenames containing parentheses", async () => {
  const html = document.createElement("div");
  html.innerHTML = '<p>行内 <img> 文本</p><p><img width="120"></p><p><span class="image-embed"><img></span></p><p><img class="link-favicon"></p>';
  await plugin.process(html, { getSectionInfo: () => null });
  assert.deepEqual([...html.querySelectorAll("p")].map(p => !!p.querySelector(".paperlive-standalone-image")), [false, true, true, false]);
  const lines = ["![a](a(1).png)", "> ![[image.png|120]]", "文字 ![b](b.png)", "![a](a.png) ![b](b.png)", "~~~", "![[code.png]]", "~~~"];
  const state = editor(lines.join("\n"));
  const centered = [];
  state.facet(EditorView.decorations)[0].between(0, state.doc.length, (from, to, deco) => {
    if (deco.spec.class === "paperlive-image-line") centered.push(state.doc.lineAt(from).number);
  });
  assert.deepEqual(centered, [1, 2]);
});

test("multi-line local images resolve against their note, reveal their source, and never fetch external content", () => {
  const calls = [];
  plugin.app = {
    metadataCache: { getFirstLinkpathDest(name, from) {
      calls.push([name, from]);
      return name === "assets/plot (1).png" ? { path: "notes/assets/plot (1).png", extension: "png" } : null;
    } },
    vault: { getResourcePath: () => "app://local/plot.png" },
  };
  const data = [
    "text", "", "![array [1, 2]", "  units|160](assets/plot%20(1).png)", "",
    "![remote", "  image](https://example.com/plot.png)", "",
    "![missing", "  file](missing.png)", "", "![one [0, 1]](single.png)",
    "~~~", "![literal", "  code](assets/plot%20(1).png)", "~~~",
  ].join("\n");
  const state = EditorState.create({
    doc: data, extensions: [live, fileInfo, plugin.extension],
  });
  const shown = widgets(state, "image");
  assert.equal(shown.length, 1);
  assert.deepEqual(calls, [["assets/plot (1).png", "notes/sample.md"], ["missing.png", "notes/sample.md"]]);
  const view = {
    state, dom: document.body, dispatch: change => { view.state = view.state.update(change).state; },
    requestMeasure() {}, focus() {},
  };
  const root = shown[0].toDOM(view);
  const img = root.querySelector("img");
  assert.equal(img.alt, "array [1, 2] units");
  assert.equal(img.width, 160);
  assert.equal(img.getAttribute("src"), "app://local/plot.png");
  img.dispatchEvent(new document.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0 }));
  assert.equal(view.state.doc.toString(), data);
  assert.equal(widgets(view.state, "image").length, 0);
  delete plugin.app;
});

test("a code sample or a link before identical math cannot steal the preview in reading view", async () => {
  const text = ["\x60(x)\x60", "[(x)](url)", "(x)", "\\(x\\)", "和", "\\(x\\)"].join(" ");
  const root = document.createElement("div");
  root.innerHTML = markdown.render(text);
  await plugin.process(root, { getSectionInfo: () => ({ text, lineStart: 0, lineEnd: 0 }) });
  assert.equal(root.querySelector("code").textContent, "(x)");
  assert.equal(root.querySelector("a").textContent, "(x)");
  assert.equal(root.querySelectorAll("mjx-container").length, 2);
  assert.equal(root.textContent.trim(), "(x) (x) (x) x 和 x");
});

test("leaving the editor restores typography without losing the caret or dirtying the document", () => {
  const text = "# Title\n\n\\(x\\)\n\n\\[\na+b\n\\]\n\n> |a|b|\n> |---|---|\n> |1|2|";
  const cases = [["marker", 0], ["math", text.indexOf("x")], ["block-math", text.indexOf("a+b")], ["table", text.indexOf("1|2")]];
  let state = editor(text);
  const [focus] = state.facet(EditorView.focusChangeEffect);
  for (const [type, anchor] of cases) {
    state = state.update({ selection: { anchor } }).state;
    assert.equal(widgets(state, type).length, 0);
    state = state.update({ effects: focus(state, false) }).state;
    assert.equal(widgets(state, type).length, 1);
    assert.equal(widgets(state, "math-preview").length, 0);
    assert.equal(state.selection.main.head, anchor);
    state = state.update({ effects: focus(state, true) }).state;
    assert.equal(widgets(state, type).length, 0);
    assert.equal(state.doc.toString(), text);
  }
});

test("quoted cell line breaks round trip, Shift+Enter stays inside the cell, and paste preserves the row", async () => {
  const first = "引言\n\n> |项目|描述|\n> |---|---|\n> | A | ";
  const initial = "上行<br />下行与 " + "\x60<br>\x60";
  const last = " |\n> | B | unchanged |\n\n尾段";
  const dom = document.createElement("div");
  const view = {
    dom, state: editor(first + initial + last), focus() {}, requestMeasure() {},
    dispatch(change) { this.state = this.state.update(change).state; },
  };
  async function openCell() {
    const table = widgets(view.state, "table")[0].toDOM(view);
    dom.replaceChildren(table);
    await new Promise(resolve => setImmediate(resolve));
    const cell = dom.querySelectorAll("td")[1];
    cell.dispatchEvent(new document.defaultView.MouseEvent("mousedown", { button: 0, bubbles: true }));
    return cell.querySelector("textarea");
  }
  const enter = (area, options = {}) => area.dispatchEvent(new document.defaultView.KeyboardEvent("keydown",
    { key: "Enter", cancelable: true, bubbles: true, ...options }));
  let area = await openCell();
  assert.ok(area);
  assert.equal(area.value, "上行\n下行与 \x60<br>\x60");
  assert.equal(enter(area, { isComposing: true }), true);
  assert.equal(enter(area, { shiftKey: true }), true);
  assert.ok(dom.contains(area));
  enter(area);
  assert.equal(view.state.doc.toString(), first + initial + last);
  area = await openCell();
  area.value += "\n新行 | 末尾\r\n另一行";
  enter(area);
  assert.equal(view.state.doc.toString(), first + initial + "<br>新行 \\| 末尾<br>另一行" + last);
  area = await openCell();
  assert.equal(area.value.split("\n").length, 4);
  assert.equal(dom.querySelectorAll("tr").length, 3);
});

test("a pointer click places the caret in a quoted cell without selecting all its text", async () => {
  const text = "intro\n> | 名称 | 备注 |\n> | --- | --- |\n> | 房屋面积 | 注释 |";
  const dom = document.createElement("div");
  const view = {
    dom, state: editor(text), focus() {}, requestMeasure() {},
    dispatch(change) { this.state = this.state.update(change).state; },
  };
  dom.append(widgets(view.state, "table")[0].toDOM(view));
  await new Promise(resolve => setImmediate(resolve));
  const td = dom.querySelector("td");
  const original = document.caretPositionFromPoint;
  document.caretPositionFromPoint = () => ({ offsetNode: td.firstChild, offset: 2 });
  try {
    td.dispatchEvent(new document.defaultView.MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 36, clientY: 20 }));
    const input = td.querySelector("textarea");
    assert.equal(input.selectionStart, 2);
    assert.equal(input.selectionEnd, 2);
    input.setRangeText("建筑", input.selectionStart, input.selectionEnd, "end");
    input.dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(view.state.doc.toString(), text.replace("房屋面积", "房屋建筑面积"));
  } finally {
    document.caretPositionFromPoint = original;
  }
});
