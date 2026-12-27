# Paperlive

Paperlive is a Typora-inspired Obsidian theme for a clean, focused Markdown writing experience. It styles Live Preview and Reading View consistently while keeping Obsidian features such as internal links and callouts.

Paperlive 是一款参考 Typora 排版的 Obsidian 主题，提供简洁、专注的 Markdown 写作体验，同时保留双链和 `> [!tip]` 等 Obsidian 原生功能。

![Paperlive light mode in Obsidian Live Preview](screenshot.png)

## Features / 特点

- Uses bundled Open Sans for Latin letters and numbers, with local system fonts for Chinese.
- Aligns heading sizes, paragraph spacing and blockquotes across views. Tables fill the text column with alternating row colors.
- Adds subtle separators between side-by-side notes while keeping pane resizing available.
- Shows clear hierarchy guides, comfortable spacing, and a soft selection background in the file tree.
- On supported desktop versions, scrolling down hides the entire note header and gives its space to the note. Scroll up anywhere to bring it back. Tabs stay visible.
- Uses pure yellow `#ffff00` for `==highlight==`.
- Supports light and dark modes and preserves native callouts such as `> [!tip]`.
- Hides the `>` marker on inactive blockquote lines in Live Preview; click the line to edit it.

中文简介：

- 英文和数字使用内嵌的 Open Sans，中文使用本机字体，无需联网。
- 统一两种视图的标题、段落与引用排版。表格占满正文宽度，从第二行数据开始隔行着色。
- 并排笔记之间保留一条细分隔线，拖拽调整宽度的区域仍可用。
- 文件树使用清晰的层级引导线、舒展的行距和柔和的选中背景。
- 桌面端向下滚动时，笔记标题栏整体收起，正文填满空出的区域。在任意位置向上滚动即可恢复，标签页始终可见。较旧的桌面内核不支持滚动方向检测时，标题栏保持可见。
- `==高亮==` 使用纯黄色 `#ffff00` 背景。
- 浅色和深色模式；`tip` 等原生 callout 保持独立样式。
- 实时预览中隐藏引用行的 `>`，仍可点击该行编辑。

## Installation / 安装

In Obsidian, open **Settings → Appearance → Themes → Manage** and search for **Paperlive**.

在 Obsidian 的 **设置 → 外观 → 主题 → 管理** 中搜索 **Paperlive**。

手动安装：从 [Releases](https://github.com/Hazenix/obsidian-paperlive-theme/releases) 下载同一版本的 `manifest.json` 和 `theme.css`，放入知识库的 `.obsidian/themes/Paperlive/`，然后在 Obsidian 中启用主题。关闭同类排版 CSS 代码片段，避免样式相互覆盖。

For manual installation, download `manifest.json` and `theme.css` from the same [release](https://github.com/Hazenix/obsidian-paperlive-theme/releases), place them in `<vault>/.obsidian/themes/Paperlive/`, then select **Paperlive** under **Settings → Appearance → Themes**. Disable overlapping CSS snippets if their styles conflict.

## Editing behavior / 编辑行为

Select **Settings → Editor → Default editing mode → Live Preview**. The theme sets the typography and colors. The [companion plugin](extras/quoted-markdown-live-preview/) adds editing behavior. You can compare Live Preview and Reading View with [preview.md](preview.md).

选择 **设置 → 编辑器 → 默认编辑模式 → 实时阅览**。主题负责字体、间距和颜色。[配套插件](extras/quoted-markdown-live-preview/)负责正文换行、公式预览和引用内编辑。可以用 [preview.md](preview.md) 在实时阅览和阅读视图之间对照。

With the plugin enabled, **Enter** starts a new paragraph in ordinary text and blockquotes, including nested quotes. **Shift+Enter** starts a new line within the paragraph. The up and down arrows move between visible lines, skipping the Markdown separator.

启用插件后，在正文和引用的普通段落中按 **Enter** 另起一段，按 **Shift+Enter** 在同一段内换行。上下方向键直接跨过段间留白。引用里会自动保留原有层级，在同层下一行开头按退格即可合并。

## Optional companion plugin / 可选配套插件

The theme store installs only the CSS theme. Copy `main.js`, `manifest.json` and `styles.css` from [the plugin folder](extras/quoted-markdown-live-preview/) to `<vault>/.obsidian/plugins/typora-quote-lists/`. Enable **Quoted Markdown Live Preview** in **Settings → Community plugins**.

主题商店只安装主题。将[插件目录](extras/quoted-markdown-live-preview/)的 `main.js`、`manifest.json` 和 `styles.css` 复制到 `<知识库>/.obsidian/plugins/typora-quote-lists/`，在 **设置 → 第三方插件** 中启用 **Quoted Markdown Live Preview**。

- Render `\(x\)` and `\[f(x)=wx+b\]` using Obsidian's MathJax. Click a formula to edit it. Use ↑ and ↓ to enter and leave standalone equations and quoted code blocks.
- In ordinary code blocks, ↑ and ↓ skip hidden fences and stop on each visible line, including blank lines.
- Press Enter after a standalone table header to create a table. In quotes and deeply indented lists, use the table toolbar to resize the table and align columns. Press Cmd/Ctrl+Enter to insert a row and Cmd/Ctrl+Shift+Backspace to remove a data row.
- 插件用 Obsidian 自带的 MathJax 排版 `\(x\)` 和 `\[f(x)=wx+b\]`。点公式编辑，移开光标恢复预览。普通括号、代码、双链及原生提示块保留原有用途。
- 在普通代码块中按 ↑ / ↓ 会跳过收起的围栏。代码里的空行和自动折行仍能逐行移动。
- 按 ↑ 或 ↓ 可以直接进入独立公式或引用代码块的正文。长行折行后逐行移动，离开时恢复预览。也可以点击代码中要修改的位置。
- 写好独占一行、首尾带竖线的表头后，按 Enter 建表。点击引用或深层列表中的表格，可以在上方工具栏调整行列数和列对齐方式。Tab 换格，⌘ Enter 或 Ctrl+Enter 插行，按住 Option 或 Alt 点击可编辑表格源码。
- 独占多行的公式按文档顺序居中编号。行内公式和写在同一行的 `\[ … \]` 不参与编号。手写的 `\tag` 会保留。

To restore Link Favicons icons in notes, use the CSS snippet below. 如需恢复正文中的 Link Favicons 图标，可启用以下 CSS 片段。

```css
body { --paperlive-favicon-display: inline-block; }
```

In ordinary and quoted lists, Shift+Enter continues the current item and Enter on a continuation adds a sibling. Backspace at the start of a continuation joins the lines. In standard bulleted task lists, the new sibling starts unchecked. Obsidian still handles Enter on ordinary list markers, checkbox clicks, code blocks and native callouts such as `> [!tip]`. Active syntax markers and complex nested blocks can still differ from Typora.

普通列表和引用列表都可以按 **Shift+Enter** 在当前项内换行，在续行按 **Enter** 添加同级条目，续行开头按退格可合并两行。标准无序任务列表的续行按 **Enter** 会生成未勾选的同级任务。普通列表首行的回车、点击复选框、代码块和 `> [!tip]` 等提示块保留 Obsidian 的原生交互。当前编辑位置的语法标记和复杂嵌套块仍可能与 Typora 有差异。

## Privacy and license / 隐私与许可

The theme and helper contain no telemetry. The theme makes no network requests. Paperlive code is distributed under the [MIT License](LICENSE). The four embedded Open Sans Latin fonts come from `@fontsource/open-sans` 4.2.1. The fonts are licensed under Apache License 2.0, included in `theme.css`. Paperlive is independent of Typora and Obsidian.

主题和配套插件均无遥测。主题不发起网络请求。Paperlive 代码采用 [MIT License](LICENSE)。内嵌的四款 Open Sans 拉丁字体来自 `@fontsource/open-sans` 4.2.1，字体采用 Apache License 2.0，授权全文随 `theme.css` 分发。Paperlive 是独立项目。
