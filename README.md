# Paperlive

Paperlive is an original Obsidian theme for writing Chinese Markdown with a calm, Typora-inspired page layout. It styles Reading View and Live Preview consistently while keeping Obsidian features such as internal links and callouts.

Paperlive 是面向中文 Markdown 写作的 Obsidian 主题：页面排版参考 Typora 的简洁风格，同时保留 Obsidian 的双链和 `> [!tip]` 等原生功能。

![Paperlive 在 Obsidian 实时预览中的浅色模式](screenshot.png)

## Features / 特点

- 系统字体优先，兼顾中文和英文，不加载远程字体或图片。
- 对齐标题、列表、表格和引用块在阅读视图与实时预览中的外观。
- 并排笔记之间保留一条细分隔线，拖拽调整宽度的区域仍可用。
- 文件树使用清晰的层级引导线、舒展的行距和柔和的选中背景。
- 顶部文件路径保持可见，当前文件名在展示与就地编辑时更醒目。
- `==高亮==` 使用纯黄色 `#ffff00` 背景。
- 浅色和深色模式；`tip` 等原生 callout 保持独立样式。
- 实时预览中隐藏引用行的 `>`，仍可点击该行编辑。

## Installation / 安装

正式收录后，可在 Obsidian 的 **设置 → 外观 → 主题 → 管理** 中搜索 **Paperlive**。

手动安装：从 [Releases](https://github.com/Hazenix/obsidian-paperlive-theme/releases) 下载同一版本的 `manifest.json` 和 `theme.css`，放入知识库的 `.obsidian/themes/Paperlive/`，然后在 Obsidian 中启用主题。关闭同类排版 CSS 代码片段，避免样式相互覆盖。

For manual installation, place `manifest.json` and `theme.css` in `<vault>/.obsidian/themes/Paperlive/`, then select **Paperlive** under **Settings → Appearance → Themes**.

## Editing behavior / 编辑行为

启用 Obsidian **设置 → 编辑器 → 默认编辑模式 → 实时预览**。Paperlive 只改变视觉样式，不改写笔记内容或 Markdown 解析规则。Obsidian 在光标所在行可能仍会显示部分 Markdown 标记；Typora 与 Obsidian 对列表内表格等语法的解析也可能不同。需要两个应用都显示为表格时，请使用顶层 Markdown 表格。

Use `> [!tip]` for native Obsidian callouts. Typora may render these as ordinary blockquotes because callouts are Obsidian syntax.

## Privacy and license / 隐私与许可

主题只有 CSS，没有 JavaScript、远程资源、网络请求或遥测。源码采用 [MIT License](LICENSE)。Paperlive 与 Typora、Obsidian 官方均无隶属关系；未复制第三方主题源码。

The theme contains CSS only. It makes no network requests and includes no telemetry. Licensed under MIT.
