# Quoted Markdown Live Preview

This optional plugin complements [Paperlive](../../README.md). Copy `main.js`, `manifest.json` and `styles.css` to `<vault>/.obsidian/plugins/typora-quote-lists/` and enable **Quoted Markdown Live Preview** in **Settings → Community plugins**. Use Live Preview to edit the rendered text.

这是 [Paperlive](../../README.md) 的可选插件。将同目录的三个程序文件复制到 `<知识库>/.obsidian/plugins/typora-quote-lists/`，在 **设置 → 第三方插件** 中启用 **Quoted Markdown Live Preview**，进入实时阅览。

## Editing / 编辑

| 操作 | 结果 |
| --- | --- |
| 在正文单独一行写 `[toc]` | 实时阅览和阅读视图显示可点击的多级目录。点击标题跳转，点击实时阅览目录右边的空白处可编辑标记 |
| 中文标点后紧跟粗体结束符和正文 | 粗体在标点处结束。后面又有粗体时，两者之间的正文保持常规字重 |
| 同一对方括号内有多个数字链接 | 在实时阅览里显示编号和分隔符。单击编号编辑对应链接，按住 ⌘ 或 Ctrl 单击可打开链接 |
| 正文中按 Enter | 另起一段，写入两个换行符，上下键直接跨过段间留白 |
| 已有换行的行首按 Enter | 保留原来的换行。按 ↑ 回到原来的行首，按一次退格可撤掉新分段 |
| 两行正文之间没有空行，在上一行末尾按 Enter | 光标停在新建的空段。再按 ↓ 到原来的下一行，按退格只撤掉新分段 |
| 在正文的空格前按 Enter | 保留空格，即使下一段从数字或括号开始，也能按一次退格合并。若后半句变成列表，刚插入的分段也能一次退回 |
| 正文中按 Shift+Enter | 在段内换行，写入一个换行符，保持正常行高 |
| 在连续空行里输入或换行 | 保留相邻可编辑的空行。输入首字母时文字留在原行，Shift+Enter 向下移动一行 |
| 单击段间留白 | 光标落到下一段、标题、普通列表或引用的正文开头。按住 Shift 点击可以扩选，也可以从留白处拖选 |
| 跨段选中标题或完整的行内公式 | 保持标题和公式的排版。点击公式内部仍能编辑 TeX |
| 在同一行的粗体、斜体、下划线、高亮、删除线或行内代码中间按 Enter 或 Shift+Enter | 两侧分别保留格式。连续换行时，起始标记跟随后面的文字，空行里不留下单独的星号或反引号 |
| 在新段开头按退格 | 一次合并刚拆开的文字和自动补上的标记。改动分隔处的标记或重开笔记后，按普通 Markdown 编辑 |
| 打开两段正文之间有两个空行的笔记 | 显示一份段间距，方向键一次跨过。按退格合并段落时会删除整个分隔。主动用 Shift+Enter 插入的换行仍可停留 |
| 引用的正文中按 Enter | 在同层引用内另起一段，分隔行保留对应数量的 `>` |
| 引用的正文中按 Shift+Enter | 直接续写下一行，自动保留原有引用前缀。新行和自动折行都与正文左侧对齐 |
| 在普通列表中按 Enter 后输入拼音 | 新条目的正文从光标处开始，输入期间圆点和编号保持原位。多位编号向左延伸，正文起点不变 |
| 普通列表中按 Shift+Enter | 在当前项里换行，正文保持对齐。再按 Enter 添加同级条目，空续行会直接变成新条目 |
| 在 `- [ ]` 或 `- [x]` 的正文中按 Shift+Enter | 续行与任务正文对齐。续行按 Enter 新建未勾选的同级任务，原任务保留勾选状态 |
| 在列表续行开头按退格 | 一次合并换行和缩进，保留原有的词间空格 |
| 在同段两行文字之间用行末双空格强制换行 | 实时阅览中显示浅色 ↓。复制时只包含原文 |
| 引用的列表中按 Enter | 在同一层继续编号或添加圆点，保留原来的空格或 Tab 缩进。空条目会退一层，最外层退出列表并保留引用 |
| 引用的列表中按 Shift+Enter | 同一项内换行，和该项正文对齐。续行开头按退格可合并到上一行 |
| 在引用或引用列表开头输入拼音 | 从第一个字母起就在正文位置显示拼音，换行后也一样 |
| 在长引用中按 ↑ / ↓ | 按屏幕上的行逐行移动。回到行首时，光标落在引用符、圆点或编号之后 |
| 按 ↑ / ↓ 经过标题和列表 | 光标在行首落到第一个文字前，跳过井号、圆点和编号。按 ← 可以回到标记里编辑 |
| 按 ↑ / ↓ 在正文和列表之间跨过段间留白 | 按原来的横向位置落到最近的文字处。即使列表里的粗体标记展开，反向移动时也保留原来的目标列 |
| 按 ↑ / ↓ 进出普通代码块 | 跳过收起的围栏和块间留白，落到第一行或最后一行代码。代码内的空行和自动折行仍逐行经过，左右键仍可进入围栏 |
| 普通引用的下一行开头按退格 | 合并两行，同时移除多余的引用标记 |
| 按上下键经过 Markdown 链接 | 保持网址和文件路径收起，避免临时折行。标题、引用和含行内代码的段落也适用。点击链接文字或用左右键进入编辑 |
| 点击 `\(…\)` 或 `\[…\]` 公式 | 编辑该处 TeX，移开光标后恢复排版 |
| 按 ↑ / ↓ 经过换行的行内公式 | 光标跟随公式折到下一行。公式比整栏还长时，可单独左右滚动查看，拉宽分栏后自动恢复 |
| 编辑独占多行的 `\[…\]` 公式或引用内的 `$$` 公式 | 在源码下同步显示排版和编号。引用标记不参与公式计算，公式中的大于号照常显示 |
| 按上下键进出独立公式或引用代码块 | 进入首行或末行源码，跳过围栏。长行先走完折行，离开后恢复预览 |
| 点击引用里的代码 | 按点击位置进入对应的行和列，保留缩进和代码里的大于号 |
| 切到另一个分栏 | 收起原分栏中的公式、引用表格和代码源码，保留编辑位置 |
| 在独立表头行末按 Enter | 自动补上分隔行和首行数据。表头须以竖线开头和结尾，也可写在引用和列表里 |
| 点击引用或深层列表中的表格 | 编辑该格的 Markdown，按 Enter 或移开焦点确认 |
| 点击表格上方的对齐按钮 | 将这一列设为左对齐、居中或右对齐。再次点击已选方向恢复默认对齐 |
| 从表头上边缘左右拖动 | 调整整列的位置，连同该列的对齐方式一起移动 |
| 从数据行左边缘上下拖动 | 调整行序，表头固定。靠近可见区域边缘时自动滚动，Esc 取消拖动 |
| 点击表格左上角的网格 | 选择行列数，也可以直接输入数字。行数包含表头，缩小时需再次确认 |
| Alt + F10 | 从单元格切到工具栏，Esc 返回单元格 |
| 单元格内按 Shift+Enter | 在单元格内换行。保存时新增的换行写为 `<br>`，不拆分表格行 |
| ↑ / ↓ | 从相邻正文进入表格，沿同列移动。多行单元格先在格内逐行移动，越过表头或末行回到正文 |
| ← / → | 在格内移动，到文字边界后进入相邻单元格 |
| Tab / Shift+Tab | 确认当前格并向后或向前移动。末格按 Tab 追加一行 |
| ⌘ Enter / Ctrl+Enter | 在当前行下方插入空行并进入同一列。若光标在表头，新增行位于对齐标记之后 |
| ⌘ Shift Backspace / Ctrl+Shift+Backspace | 删除当前数据行，至少保留表头和一行数据 |
| Esc | 取消当前格的修改 |
| Option / Alt + 单击嵌套表格 | 展开整张表的 Markdown，可调整列对齐或增减行列 |

In Live Preview, Enter starts a paragraph and Shift+Enter adds a single line break. Both keys preserve the current quote depth. Backspace joins consecutive lines at the same depth in one step. On an empty quoted line, Enter uses Obsidian's built-in behavior.

Enter and Shift+Enter preserve paired emphasis, underline and inline code when splitting within a word on the same line. Repeated breaks keep the opening markers with the following text. Backspace removes one break at a time and joins the formatting on the last one. Editing the delimiters or reopening the file ends this behavior.

自动补标记只处理同一行内能明确配对的格式。紧贴空格的强调、会拼出四个星号或下划线的嵌套、链接和公式内部都保留原来的标记。

Pressing Enter on either side of an existing line break keeps that break. The new paragraph stays editable, and Backspace removes it in one step. Reading View preserves consecutive spaces between words in paragraphs and list items.

阅读视图保留段落和列表项中文字之间的连续空格，包括粗体和行内代码旁的空格。换行数量和复制出的文本保持原样。

在浅色模式下，阅读视图和引用里的 Python 代码沿用实时阅览的变量、布尔值和内置函数配色。插件会区分直接调用的内置函数和点号后的同名方法，也会给装饰器、格式说明和实例参数单独着色。整块渲染时，未闭合的三引号会延续到块尾。复制时保留原代码。

In light mode, Python blocks in Reading View and quotes use the Live Preview colors for variables, booleans and builtins. Decorators, format specifiers and instance parameters have distinct colors. When a whole block is available, an unfinished triple-quoted string extends to the end of the block. Copying preserves the code.

In wrapped quotes, ↑ and ↓ follow each visual line. At the left edge the caret stays after the quote or list marker. New blank lines in a quote align with the text above.

When you move vertically into a heading or list, the caret stays in the text and keeps the original target column for the next move. Use the left arrow to edit the Markdown prefix. Task checkboxes and callouts keep their native behavior.

Moving up or down across a Markdown link keeps its destination folded, including in headings, quotes and paragraphs with inline code. Click the label or move horizontally to edit the link. Link examples inside code stay visible.

When the backticks are hidden, Chinese punctuation following inline code stays with the last character. Long code spans can still wrap.

单反引号收起后，紧跟行内代码的中文逗号、顿号、句号等会和代码的最后一个字一起换行。长代码仍可折行，复制时保留原始 Markdown。

With Paperlive, ordinary list markers stay in place during IME composition. The plugin reserves space for extra digits so that the text stays aligned when numbering reaches 10. Within an item, Shift+Enter adds an aligned continuation. Enter on that line adds a sibling. Backspace at its start rejoins the text. A faint arrow marks two trailing spaces that force a line break in the same paragraph.

In a standard bulleted task, Shift+Enter aligns the next line with the task text. Pressing Enter there adds an unchecked task at the same level. The previous task keeps its checkbox state.

In a quoted list, Enter creates a sibling item and Shift+Enter continues the same item. Both preserve tab and space indentation. Press Enter on an empty item to move up one level.

Live Preview numbers ordinary and quoted lists from the first item at each level. Inserting or removing an item updates the displayed numbers. The plugin preserves the digits you wrote on other lines. Click a renumbered item’s number to select its original digits.

Use ↑ or ↓ to enter a standalone equation or quoted code block. The caret skips the opening and closing markers and follows wrapped lines. Click a character in quoted code to edit at that position.

Inline equations wrap with their caret positions. An equation wider than the text column scrolls horizontally on its own. Widening the pane restores the normal inline layout.

目录收录正文中以 `#` 到 `######` 开头的标题。引用、代码围栏、属性区和公式中的标题不会混入目录。即使两个标题同名，点击目录也会按各自的行号跳转。改动标题后实时阅览会更新目录，原文件只保留 `[toc]` 标记。

Place `[toc]` on its own line to display a table of contents in both views. Links target the corresponding heading line, including repeated titles. Click the space beside an entry in Live Preview to edit the marker.

Live Preview displays grouped numeric HTTP and HTTPS references as a compact list of numbers. Click a number to edit its Markdown. Cmd-click or Ctrl-click to follow the link.

正文换行只在实时阅览中生效。空引用行和普通列表首行上的 Enter、空任务、勾选操作、自定义任务状态、输入法选字、提示块、代码块和普通表格沿用 Obsidian 的原生交互。

普通列表和引用里的有序列表都按每一层的首项顺序编号。插入或删除条目后，实时阅览会更新后续编号，插件保留其他行原有的数字。单击重新编号的数字就能选中原始数字，句点和空格会保留。引用里的代码框和表格结束后，续段保留所在列表的缩进。

列表里的续段与列表项使用相同的段间距。列表内的引用框上下各留 1rem，框内段落之间留 0.5rem。配合新版主题使用时，每一级的列表正文、续段和引用框都按 30px 缩进。

Typing on the last blank line keeps the preceding editable row in place. Shift+Enter moves down one line. Two consecutive Shift+Enter presses keep the middle line editable, including after undo and redo. To keep these breaks when you reopen a note, the plugin remembers ambiguous line breaks in Obsidian's vault-local storage. Only numeric offsets and fingerprints of the path and content are cached. No markers are added to Markdown.

One or two blank lines between a heading and ordinary text form one heading gap. The same rule applies where a list or blockquote meets a paragraph. Explicit soft breaks keep their own caret stops. A horizontal rule keeps its editable line, with its height accounted for in the surrounding space.

井号标题与正文之间的一行或两行空白显示为同一段标题间距。列表、引用与正文之间也按段落留白。用左右键移入间距可以编辑原来的空行。分隔线本身占用的行高计入上下留白。

同一列表中两个条目之间的连续两行空白按一处条目间距显示。引用正文与下方标题之间连续两行只有引用符时，也只留一处标题间距。按 Shift+Enter 添加的换行仍可单独编辑。

独立图片、普通代码块、表格和分隔线旁的一行或两行空白只显示一次间距。按 ↑ 或 ↓ 可以跨过留白。代码块里的空行仍可逐行编辑。表格允许省略最外侧的竖线，行内代码中的竖线不会影响正文分段。

One or two blank lines next to images, fenced code, tables and horizontal rules form a single gap. Arrow keys skip the gap while blank lines inside code remain editable. Tables may omit the outer pipes. A pipe inside inline code does not prevent a paragraph break.

代码围栏可以紧跟列表标记。代码结束后的引用可以正常分段，代码内的回车仍由 Obsidian 处理。跨行图片说明和图表外侧的空行按段间距显示。空段里残留少量空格时，光标仍可以停在该段并编辑这些空格。

Code fences can start on the same line as a list marker. Quotes following the fence support paragraph breaks, and Obsidian handles Enter inside the code. Multiline images and diagrams keep their surrounding paragraph spacing. An empty paragraph containing a few spaces remains editable.

空行之后或文档开头的四列缩进代码会按整块排版。编辑器只收起开头的四列缩进，额外的缩进和代码内部空行照常显示。用左箭头移入行首可以编辑缩进。列表续行保留原来的层级。

Indented code at the top level uses the same layout as fenced code. Only the four columns that mark the block are folded. Move left into the prefix to edit it. Extra indentation, blank lines inside code and list continuations are preserved.

在标题下一段的开头按 Shift+Enter，光标只向下移动一行，标题间距保持不变。按 Enter 则另起一段。按退格可以回到原来的位置。

连续按两次 Shift+Enter 后，光标可以停在中间的空行。撤销、重做或删除后再撤销，都会恢复原来的落点。原文件在本机重新打开时，路径和正文都匹配才会恢复这些换行。

两次软换行和一次分段可能生成完全相同的 Markdown。插件仅在 Obsidian 当前库的本机存储中记住可能混淆的换行位置、路径和内容的校验值，不保存正文或明文路径，也不在笔记里添加隐藏字符。最多记住最近 64 篇，每篇最多 512 个换行位置。跨设备、文件改名、超出缓存范围或本机缓存不可用时，重新打开按 Markdown 本身排版。

Click a formula to edit TeX. Tables in quotes and deeply indented list items support cell editing. Shift+Enter inserts a line break in the cell. Enter or blur commits the change, Tab and Shift+Tab move between cells, and Escape cancels. Arrow keys navigate across cell boundaries and follow wrapped lines. Use Cmd/Ctrl+Enter to insert a row below, or Tab in the last cell to append a row. Option/Alt-click opens the table source. Normal tables keep Obsidian's native editor.

Press Enter at the end of a standalone pipe-delimited header to create a table. In nested tables, use the toolbar to resize or set column alignment. Press Cmd/Ctrl+Shift+Backspace to delete a data row. The header and at least one data row are kept.

列表中的表格缩进达到四列、且相对列表正文额外缩进不超过三列时，插件会按列表层级显示表格。插行时保留原来的制表符和空格。独立的缩进代码、围栏代码和顶层表格仍由 Obsidian 处理。

工具栏只在编辑嵌套表格时显示。列太窄时仅显示当前列的对齐按钮。网格可直接选到 6 列、10 行，更大的表可输入数字。为避免一次生成过多单元格，调整后的表格最多包含 10 万个单元格。缩小时从右边和底部裁掉多余列和行，确认前可按 Esc 退出。

普通表格沿用 Obsidian 原生编辑器。引用表格需有首尾竖线、有效分隔行和一致的引用前缀。预览不会批量改写笔记。确认单元格修改时只更新该格，原有表格分隔线和其余单元格保持不变。源码模式不启用预览。

Standalone images are centered. For multiline image descriptions the plugin resolves local files through the current note's vault. Click the image to edit the Markdown. Code examples in blockquotes preserve indentation and literal symbols.

独立图片居中，段落中的行内图片保留原位。图片说明跨行时，插件仅通过当前笔记所在的知识库解析本地附件。点图可编辑 Markdown。附件缺失或无法加载时保留原文。

Live Preview also formats bold, italic and inline code inside plain `<u>…</u>` spans. Links, embedded content and nested HTML stay with Obsidian.

实时阅览支持在普通 `<u>…</u>` 下划线中显示粗体、斜体和行内代码。含链接、嵌入、公式或其他 HTML 标签的内容交给 Obsidian 处理。

## Verification / 验证

From the repository root with Node.js 24, run `npm ci --prefix tests` and `npm test --prefix tests`. The suite uses CodeMirror and Markdown-it with a simulated Obsidian host and MathJax. Check the real fonts, TeX rendering and interactions in [preview.md](../../preview.md).

使用 Node.js 24 在仓库根目录运行 `npm ci --prefix tests` 和 `npm test --prefix tests`。测试使用真实 CodeMirror 和 Markdown-it，模拟 Obsidian 宿主与 MathJax。

To check existing notes, set `PAPERLIVE_NOTES` to absolute file paths separated by the system path delimiter. The check reads files locally and moves the selection in memory. Check wrapping and spacing in both editors at the same font size and text width.

也可以用已有笔记检查连续空行和下划线内的行内格式。测试只读本机文件，在内存中移动光标、重建预览行，并检查代码中的字面量是否保持原样。macOS 和 Linux 用 `:` 分隔多个绝对路径，Windows 用 `;`。实际排版需在两个应用中打开同一份原文，保持字号和正文宽度一致。

```sh
PAPERLIVE_NOTES="/path/to/first.md:/path/to/second.md" npm test --prefix tests
```

For an optional local comparison on macOS, pass Obsidian's extracted `app.css` and the Typora `TypeMark/style` directory to the command below. The stylesheets stay on your machine.

在 macOS 上还可以用本机的 Obsidian `app.css` 和 Typora `TypeMark/style` 目录做对照。在仓库根目录执行以下命令，将两个参数替换为本机路径。

```sh
npm run compare --prefix tests -- "/path/to/app.css" "/path/to/TypeMark/style"
```

脚本用 jsdom 对比浅色正文和实时阅览中对应元素的计算样式，单独列出表格行高。它无法测量字形、换行、折叠边框或真实光标位置。这些项目仍需在相同字号和栏宽下用两个应用打开同一篇文稿核对。
