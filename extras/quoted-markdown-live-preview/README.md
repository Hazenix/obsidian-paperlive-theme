# Quoted Markdown Live Preview

This optional plugin complements [Paperlive](../../README.md). Copy `main.js`, `manifest.json` and `styles.css` to `<vault>/.obsidian/plugins/typora-quote-lists/` and enable **Quoted Markdown Live Preview** in **Settings → Community plugins**. Use Live Preview to edit the rendered text.

这是 [Paperlive](../../README.md) 的可选插件。将同目录的三个程序文件复制到 `<知识库>/.obsidian/plugins/typora-quote-lists/`，在 **设置 → 第三方插件** 中启用 **Quoted Markdown Live Preview**，进入实时阅览。

## Editing / 编辑

| 操作 | 结果 |
| --- | --- |
| 点击 `\(…\)` 或 `\[…\]` 公式 | 编辑该处 TeX，移开光标后恢复排版 |
| 点击引用表格的单元格 | 编辑该格的 Markdown，按 Enter 或移开焦点确认 |
| Tab / Shift+Tab | 确认当前格并向后或向前移动 |
| Esc | 取消当前格的修改 |
| Option / Alt + 单击引用表格 | 展开整张表的 Markdown，可调整列对齐或增减行列 |

Click a formula to edit TeX. Click a quoted table cell to edit its Markdown. Enter or blur commits the change, Tab and Shift+Tab move between cells, and Escape cancels. Option/Alt-click opens the table source. Normal tables keep Obsidian's native editor.

普通表格沿用 Obsidian 原生编辑器。引用表格需有首尾竖线、有效分隔行和一致的引用前缀。预览不会批量改写笔记。确认单元格修改时只更新该格，原有表格分隔线和其余单元格保持不变。源码模式不启用预览。

## Verification / 验证

From the repository root with Node.js 24, run `npm ci --prefix tests` and `npm test --prefix tests`. The suite uses CodeMirror and Markdown-it with a simulated Obsidian host and MathJax. Check the real fonts, TeX rendering and interactions in [preview.md](../../preview.md).

使用 Node.js 24 在仓库根目录运行 `npm ci --prefix tests` 和 `npm test --prefix tests`。测试使用真实 CodeMirror 和 Markdown-it，模拟 Obsidian 宿主与 MathJax。用 [preview.md](../../preview.md) 在应用内核对字体、公式和编辑操作。
