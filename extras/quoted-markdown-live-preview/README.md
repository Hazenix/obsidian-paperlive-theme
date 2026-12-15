# Quoted Markdown Live Preview

Paperlive's optional Obsidian plugin for headings, lists, and tables inside blockquotes in Live Preview. The theme's CSS cannot change Obsidian's Markdown parsing, so the theme directory does not install this plugin.

Paperlive 的可选配套插件，用于在 Obsidian 实时阅览中显示引用内的标题、列表标记和表格。主题 CSS 无法改变 Markdown 解析行为，因此从社区主题目录安装 Paperlive 时不会自动安装它。

## Install / 安装

1. Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/typora-quote-lists/`.
2. In Obsidian, open **Settings → Community plugins** and enable **Quoted Markdown Live Preview**.
3. Use **Live Preview** to see the formatting. Click a rendered table to edit its Markdown source.

将这三个文件放入 `<知识库>/.obsidian/plugins/typora-quote-lists/`，在 **设置 → 第三方插件** 启用 **Quoted Markdown Live Preview**。在实时阅览中，点击表格可编辑对应 Markdown 源码。

The plugin does not rewrite notes, load remote assets, or send data over the network. Table cells are not edited directly as in Typora; clicking a table reveals the original Markdown. Source mode is unchanged.

插件不会改写笔记、加载远程资源或联网发送数据。表格单元格目前无法像 Typora 那样直接编辑；点击表格后会显示原始 Markdown。源码模式保持原样。
