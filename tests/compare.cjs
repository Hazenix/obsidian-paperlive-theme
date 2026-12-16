// 只读本机样式表。应用源码和用户笔记都不进入仓库。
const { JSDOM } = require("jsdom");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const assert = require("node:assert/strict");

const [obsidianCSS, typoraStyle] = process.argv.slice(2);
if (!obsidianCSS || !typoraStyle) {
  throw Error("Usage: npm run compare -- <obsidian-app.css> <typora-style-directory>");
}

const content = [
  "<p>段落</p>",
  ...[1, 2, 3, 4, 5, 6].map(level => "<h" + level + ">Heading 标题</h" + level + ">"),
  '<p class="body">正文 <strong>重点</strong> <em>强调</em> <a class="external-link" href="#">链接</a> <code>variable</code></p>',
  "<blockquote><p>引用 <strong>重点</strong></p></blockquote>",
  "<ul><li>项目</li></ul><ol><li>步骤</li></ol>",
  '<pre class="md-fences">value = 1</pre><hr>',
  "<table><thead><tr><th>标题</th><th>说明</th></tr></thead><tbody><tr><td>1</td><td>第一行<br>第二行</td></tr><tr><td>2</td><td>单行</td></tr></tbody></table>",
  "<blockquote><table><thead><tr><th>引用表头</th></tr></thead><tbody><tr><td>第一行<br>第二行</td></tr></tbody></table></blockquote>",
].join("");
const editor = '<div class="markdown-source-view mod-cm6 is-live-preview"><div class="cm-s-obsidian">' +
  '<div class="cm-content"><div class="cm-line text-row">正文</div><div class="cm-line plain-empty"><br></div>' +
  '<div class="cm-line paperlive-gap cm-active"><br></div><div class="cm-line paperlive-gap"><br></div>' +
  '<div class="paperlive-paragraph-break"></div></div>' +
  [1, 2, 3, 4, 5, 6].map(level =>
    '<div class="cm-line HyperMD-header HyperMD-header-' + level + '">Heading 标题</div>').join("") +
  '<div class="cm-line"><span class="cm-strong">重点</span><span class="cm-inline-code">variable</span></div>' +
  '<div class="cm-line HyperMD-codeblock">value = 1</div>' +
  '<div class="cm-table-widget markdown-rendered"><div class="table-wrapper"><table class="table-editor">' +
  '<thead><tr><th><div class="table-cell-wrapper">标题</div></th></tr></thead>' +
  '<tbody><tr><td><div class="table-cell-wrapper">第一行<br>第二行</div></td></tr></tbody></table></div></div>' +
  '<div class="typora-quote-table markdown-rendered"><table><thead><tr><th>引用表头</th></tr></thead><tbody><tr><td>第一行<br>第二行</td></tr></tbody></table></div>' +
  '</div></div>';

function styleReader(html, files) {
  const { window } = new JSDOM('<!doctype html><body class="theme-light">' + html + "</body>");
  const { document } = window;
  for (const path of files) {
    const style = document.createElement("style");
    style.textContent = readFileSync(path, "utf8");
    document.head.append(style);
    assert.ok(style.sheet?.cssRules.length, "No CSS rules in " + path);
  }
  return selector => {
    const element = document.querySelector(selector);
    assert.ok(element, selector);
    return window.getComputedStyle(element);
  };
}

const reference = styleReader('<div id="write">' + content + "</div>",
  ["base.css", "base-control.css", "mac.css", "themes/github.css"].map(file => join(typoraStyle, file)));
const actual = styleReader(
  '<div class="workspace-leaf-content" data-type="markdown"><div class="markdown-preview-view markdown-rendered">' +
  content + "</div>" + editor + "</div>",
  [obsidianCSS, join(__dirname, "../theme.css"), join(__dirname, "../extras/quoted-markdown-live-preview/styles.css")]);

const failed = [];
let count = 0;
const type = ["fontSize", "fontWeight", "lineHeight", "letterSpacing", "color", "fontStyle"];
const box = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "backgroundColor", "borderRadius"];
function compare(selector, target = selector, props = type) {
  const expected = reference(selector);
  const computed = actual(target);
  for (const key of props) {
    count++;
    if (expected[key] !== computed[key]) {
      failed.push({ selector: target, property: key, Typora: expected[key], Paperlive: computed[key] });
    }
  }
}

for (let level = 1; level <= 6; level++) {
  const props = level < 3 ? [...type, "borderBottomColor", "borderBottomWidth"] : type;
  compare("h" + level, "h" + level, props);
  compare("h" + level, ".HyperMD-header-" + level, props);
}
for (const selector of ["p.body", "strong", "em", "p a", "blockquote", "blockquote strong", "ul li", "ol li"]) {
  compare(selector);
}
compare("strong", ".cm-strong");
compare("p.body", "p.body", ["marginTop", "marginBottom"]);
for (const row of [".text-row", ".plain-empty", ".paperlive-gap.cm-active", ".paperlive-gap:not(.cm-active)"]) {
  compare("p.body", ".cm-content " + row, ["lineHeight"]);
}
assert.equal(actual(".paperlive-paragraph-break").height, reference("p.body").marginBottom);
compare("blockquote", "blockquote", ["paddingLeft", "paddingRight", "borderLeftWidth", "borderLeftColor"]);
compare("p a", "p a", ["paddingRight", "backgroundImage", "textDecorationLine"]);
compare("p code", "p code", [...type, ...box, "borderTopWidth", "borderTopColor"]);
compare("p code", ".cm-inline-code", [...type, ...box, "borderTopWidth", "borderTopColor"]);
compare("pre", "pre", [...type, ...box]);
compare("pre", ".HyperMD-codeblock");
// 实时阅览中的内边距属于 wrapper，垂直对齐由外层单元格控制。
for (const tag of ["td", "th"]) {
  const cell = ".cm-table-widget " + tag;
  const visual = [...type, ...box.slice(0, 4), "whiteSpace", "overflowWrap"];
  const layout = ["verticalAlign", "minWidth", "wordBreak"];
  compare(tag, ".markdown-preview-view " + tag, [...visual, ...layout]);
  compare(tag, cell, layout);
  compare(tag, cell + " .table-cell-wrapper", visual);
  compare("blockquote " + tag, ".typora-quote-table " + tag, [...visual, ...layout]);
  compare("blockquote " + tag, ".markdown-preview-view blockquote " + tag, [...visual, ...layout]);
}
// 两套 CSS 分别在 ul/ol 和 li 上实现列表缩进。
for (const selector of ["ul", "ol"]) {
  const indent = read => parseFloat(read(selector).paddingLeft) + parseFloat(read(selector + " li").marginLeft);
  count++;
  if (indent(reference) !== indent(actual)) {
    failed.push({ selector, property: "indent", Typora: indent(reference), Paperlive: indent(actual) });
  }
}
for (const [expected, computed] of [["height", "borderTopWidth"], ["backgroundColor", "borderTopColor"]]) {
  count++;
  if (reference("hr")[expected] !== actual("hr")[computed]) {
    failed.push({ selector: "hr", property: expected, Typora: reference("hr")[expected], Paperlive: actual("hr")[computed] });
  }
}
console.log("Table cell line-height (Typora / Paperlive)", reference("td").lineHeight, "/", actual("td").lineHeight);
console.log("Matched " + (count - failed.length) + "/" + count + " computed style properties.");
if (failed.length) {
  console.table(failed);
  process.exitCode = 1;
}
