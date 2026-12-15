// 只替代 Obsidian 宿主和 MathJax，选区、装饰冲突和 Markdown DOM 使用真实库。
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");
const { EditorState, RangeSet, StateField } = require("@codemirror/state");
const { Decoration, EditorView } = require("@codemirror/view");
const { JSDOM } = require("jsdom");
const markdown = require("markdown-it")();
const { document } = new JSDOM("").window;
const live = StateField.define({ create: () => true, update: value => value });
const host = {
  MarkdownRenderer: { async renderMarkdown(markup, parent) { parent.innerHTML = markdown.render(markup); } },
  Plugin: class {
    registerEditorExtension(extension) { this.extension = extension; }
    registerMarkdownPostProcessor(process) { this.process = process; }
  },
  editorLivePreviewField: live,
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
  const key = key => dom.querySelector("input")
    .dispatchEvent(new document.defaultView.KeyboardEvent("keydown", { key, bubbles: true }));
  await draw();
  click(0);
  assert.equal(dom.querySelector("input").value, "a\\|b");
  dom.querySelector("input").value = "c|d";
  key("Tab");
  await draw();
  assert.equal(dom.querySelector("input").value, "42");
  dom.querySelector("input").value = "43";
  key("Escape");
  const edited = original.replace("a\\|b", "c\\|d");
  assert.equal(view.state.doc.toString(), edited);
  click(1);
  dom.querySelector("input").value = "44";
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

test("a mounted CodeMirror editor shows numbered math, editing and undo preserve the source", async () => {
  const { undo, history } = require("@codemirror/commands");
  const win = document.defaultView;
  win.requestAnimationFrame = callback => setTimeout(callback, 16);
  win.cancelAnimationFrame = clearTimeout;
  const prior = { window: global.window, document: global.document, Window: global.Window, MutationObserver: global.MutationObserver };
  Object.assign(global, { window: win, document, Window: win.Window, MutationObserver: win.MutationObserver });
  const doc = [
    "intro", "", "> | 名称 | 说明 |", "> | --- | --- |", "> | x | 变量 |",
    "", "> $$", "> t>0", "> $$", "", "\\[", "f(x)=wx+b", "\\]", "", "end",
  ].join("\n");
  const view = new EditorView({
    parent: document.body, doc, extensions: [history(), live, plugin.extension],
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...view.dom.querySelectorAll("[data-paperlive-number]")].map(el => el.dataset.paperliveNumber), ["1", "2"]);
    const cell = view.dom.querySelector(".typora-quote-table td");
    cell.dispatchEvent(new win.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
    const field = cell.querySelector("input");
    field.value = "z";
    field.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    assert.equal(view.state.doc.toString(), doc.replace("| x |", "| z |"));
    assert.equal(undo(view), true);
    assert.equal(view.state.doc.toString(), doc);
    view.dispatch({ selection: { anchor: doc.indexOf("t>0") } });
    assert.equal(view.dom.querySelectorAll("[data-paperlive-number]").length, 1);
    assert.equal(view.dom.querySelector("[data-paperlive-number]").dataset.paperliveNumber, "2");
  } finally {
    view.destroy();
    Object.assign(global, prior);
  }
});
