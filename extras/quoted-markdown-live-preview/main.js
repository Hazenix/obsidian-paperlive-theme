const { editorLivePreviewField, MarkdownRenderer, Plugin } = require("obsidian");
const { StateField } = require("@codemirror/state");
const { Decoration, EditorView, WidgetType } = require("@codemirror/view");

const quotedListMarker = Decoration.mark({ class: "typora-quote-list-marker" });
const quotedListPattern = /^(?:[ \t]{0,3}>[ \t]*)+[ \t]*[-+*](?=[ \t]|$)/;
const quotedHeadingPattern = /^(?:[ \t]{0,3}>[ \t]*)+([#]{1,6})(?=[ \t])/;
const quotedTableLinePattern = /^([ \t]{0,3}(?:>[ \t]*)+)(\|.*\|)[ \t]*$/;
const tableSeparatorPattern = /^\|(?:[ \t]*:?-{3,}:?[ \t]*\|)+$/;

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
    const container = document.createElement("div");
    container.className = "typora-quote-table markdown-rendered";
    container.style.marginInlineStart = `${this.indent}ch`;
    container.addEventListener("mousedown", event => {
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.start } });
      view.focus();
    });
    void MarkdownRenderer.renderMarkdown(this.markdown, container, "", this.plugin);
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

function getQuotedDecorations(state, plugin) {
  if (!state.field(editorLivePreviewField, false)) return Decoration.none;
  const decorations = [];
  const doc = state.doc;

  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    const table = getQuotedTable(doc, number);
    if (table) {
      const selection = state.selection.main;
      const editingTable = selection.from <= table.to && selection.to >= table.from;
      if (!editingTable) {
        // Block replacements must come from a StateField, not a ViewPlugin.
        decorations.push(Decoration.replace({
          widget: new QuotedTableWidget(plugin, table.markdown, table.from, table.indent),
          block: true,
        }).range(table.from, table.to));
        number = table.lastLineNumber;
        continue;
      }
    }

    const heading = quotedHeadingPattern.exec(line.text);
    if (heading) {
      const level = heading[1].length;
      decorations.push(Decoration.line({
        attributes: { class: `typora-quote-heading typora-quote-heading-${level}` },
      }).range(line.from));
      if (state.selection.main.head < line.from ||
          state.selection.main.head > line.to) {
        const markerFrom = line.from + heading[0].length - level;
        decorations.push(Decoration.replace({}).range(markerFrom, markerFrom + level + 1));
      }
    }

    const match = quotedListPattern.exec(line.text);
    if (match) {
      // Keep the Markdown source intact so Typora and Reading View still parse a real list.
      const markerFrom = line.from + match[0].length - 1;
      decorations.push(quotedListMarker.range(markerFrom, markerFrom + 1));
    }
  }

  return Decoration.set(decorations, true);
}

module.exports = class QuoteListLivePreview extends Plugin {
  onload() {
    const thisPlugin = this;
    const quotedDecorations = StateField.define({
      create(state) { return getQuotedDecorations(state, thisPlugin); },
      update(decorations, transaction) {
        return transaction.docChanged || transaction.selectionSet || transaction.reconfigured
          ? getQuotedDecorations(transaction.state, thisPlugin)
          : decorations;
      },
      provide: field => EditorView.decorations.from(field),
    });
    this.registerEditorExtension(quotedDecorations);
  }
};
