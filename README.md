# Paperlive

Paperlive is a Typora-inspired Obsidian theme for a clean, focused Markdown writing experience. It styles Live Preview and Reading View consistently while keeping Obsidian features such as internal links and callouts.

Paperlive 是一款参考 Typora 排版的 Obsidian 主题，提供简洁、专注的 Markdown 写作体验，同时保留双链和 `> [!tip]` 等 Obsidian 原生功能。

![Paperlive light mode in Obsidian Live Preview](screenshot.png)

## Features / 特点

- Uses system fonts without loading remote fonts or images.
- Gives headings, lists, tables, and blockquotes a consistent appearance in Live Preview and Reading View.
- Adds subtle separators between side-by-side notes while keeping pane resizing available.
- Shows clear hierarchy guides, comfortable spacing, and a soft selection background in the file tree.
- Keeps the file path visible and makes the current filename easier to read and edit.
- Uses pure yellow `#ffff00` for `==highlight==`.
- Supports light and dark modes and preserves native callouts such as `> [!tip]`.
- Hides the `>` marker on inactive blockquote lines in Live Preview; click the line to edit it.

中文简介：

- 使用系统字体，不加载远程字体或图片。
- 对齐标题、列表、表格和引用块在阅读视图与实时预览中的外观。
- 并排笔记之间保留一条细分隔线，拖拽调整宽度的区域仍可用。
- 文件树使用清晰的层级引导线、舒展的行距和柔和的选中背景。
- 顶部文件路径保持可见，当前文件名在展示与就地编辑时更醒目。
- `==高亮==` 使用纯黄色 `#ffff00` 背景。
- 浅色和深色模式；`tip` 等原生 callout 保持独立样式。
- 实时预览中隐藏引用行的 `>`，仍可点击该行编辑。

## Installation / 安装

In Obsidian, open **Settings → Appearance → Themes → Manage** and search for **Paperlive**.

在 Obsidian 的 **设置 → 外观 → 主题 → 管理** 中搜索 **Paperlive**。

手动安装：从 [Releases](https://github.com/Hazenix/obsidian-paperlive-theme/releases) 下载同一版本的 `manifest.json` 和 `theme.css`，放入知识库的 `.obsidian/themes/Paperlive/`，然后在 Obsidian 中启用主题。关闭同类排版 CSS 代码片段，避免样式相互覆盖。

For manual installation, download `manifest.json` and `theme.css` from the same [release](https://github.com/Hazenix/obsidian-paperlive-theme/releases), place them in `<vault>/.obsidian/themes/Paperlive/`, then select **Paperlive** under **Settings → Appearance → Themes**. Disable overlapping CSS snippets if their styles conflict.

## Editing behavior / 编辑行为

Enable **Settings → Editor → Default editing mode → Live Preview**. Paperlive changes appearance only; it does not rewrite notes or Markdown parsing. Obsidian may still show some Markdown markers on the active line. Typora and Obsidian can parse constructs such as tables inside lists differently.

启用 Obsidian **设置 → 编辑器 → 默认编辑模式 → 实时预览**。Paperlive 只改变视觉样式，不改写笔记内容或 Markdown 解析规则。Obsidian 在光标所在行可能仍会显示部分 Markdown 标记；Typora 与 Obsidian 对列表内表格等语法的解析也可能不同。

Use `> [!tip]` for native Obsidian callouts. Typora may render these as ordinary blockquotes because callouts are Obsidian syntax.

## Optional Live Preview helper / 可选实时预览插件

Obsidian's Live Preview may show Markdown source for headings and tables inside blockquotes, including blockquotes nested in lists. The [optional companion plugin](extras/quoted-markdown-live-preview/) renders those elements without changing note files. It also displays list markers inside blockquotes. Clicking a rendered table reveals its Markdown source for editing.

Obsidian 实时阅览可能把引用内的标题和表格显示为 `####`、`|` 源码，列表中的引用也会受影响。[可选配套插件](extras/quoted-markdown-live-preview/)可以渲染这些内容，同时保留笔记原文；点击表格会显示 Markdown 源码供编辑。主题市场只安装主题，不会自动安装此插件。

To install it manually, copy `main.js`, `manifest.json`, and `styles.css` from that folder to `<vault>/.obsidian/plugins/typora-quote-lists/`, then enable **Quoted Markdown Live Preview** in **Settings → Community plugins**. This helper is separate from the community theme and is not installed by the theme store.

手动安装时，将该目录的三个文件复制到 `<知识库>/.obsidian/plugins/typora-quote-lists/`，再到 **设置 → 第三方插件** 启用 **Quoted Markdown Live Preview**。

## Privacy and license / 隐私与许可

The theme contains CSS only. It makes no network requests and includes no telemetry. It is licensed under the [MIT License](LICENSE). Paperlive is not affiliated with Typora or Obsidian, and it does not copy third-party theme source code.

主题只有 CSS，没有 JavaScript、远程资源、网络请求或遥测。源码采用 [MIT License](LICENSE)。Paperlive 与 Typora、Obsidian 官方均无隶属关系；未复制第三方主题源码。
