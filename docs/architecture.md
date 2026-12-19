# md-reader 架构设计

状态：V1 设计已定稿（Samuel-J 于 2026-12-19 确认全部建议）。

## 1. 产品定位

md-reader 是一个 VS Code 插件，只做一件事：**纯阅读开关**。

- 在当前 Tab 内，一键把正在编辑的 Markdown 文档切换成适合阅读的渲染样式。
- 再按一次，一键切回源码编辑器，视口停在刚才读到的位置。
- 阅读视图**只读**，任何操作都不写回源文件，不产生 Git diff 变化。

明确不做：

- 不做所见即所得编辑。需要改字时切回原生源码编辑器，保留 Vim、补全和 Git 体验。
- 不做在源码文本里隐藏标记的「无标记」模式。Monaco 固定行高撑不开标题、表格、多行公式和图表。
- 不做多余工具栏，把屏幕留给正文。

核心体验目标是**原位切换、精准留位**：往返切换不新开 Tab、不闪烁，位置零跳动。

## 2. 分层架构

```
src/
  domain/       纯逻辑：锚点与行号映射、宿主与 webview 的消息契约。不依赖 vscode、DOM、Node 内置模块。
  extension.ts  插件入口，导出 activate / deactivate。
  extension/    Extension Host（Node）：VS Code API、视图切换、Markdown 渲染、webview HTML、文档与链接处理。
  webview/      阅读视图（浏览器）：渲染结果展示、滚动锚点上报、双击与链接点击事件。
dist/
  extension.cjs 宿主产物（CommonJS，vscode 为 external）
  webview.js    阅读视图产物（IIFE，运行时内联进 HTML）
  webview.css   阅读视图样式（运行时内联进 HTML）
  mermaid.js    离线 Mermaid v13 独立产物（仅含 Mermaid 的文档按需加载）
```

依赖方向由 `.dependency-cruiser.cjs` 强制：

- `domain` 只能依赖 `domain`，不能依赖 `vscode` 或 Node 内置模块。
- `extension` 可以依赖 `domain`，不能依赖 `webview`。
- `webview` 可以依赖 `domain`，不能依赖 `vscode`、Node 内置模块或 `extension`。
- 宿主与 webview 之间只通过 `postMessage` 通信，消息类型定义放在 `src/domain/`。

`npm run check:guardrails` 用反向测试数据确认这些规则确实会拦截违规引用。

TypeScript 分两份配置：`tsconfig.json` 检查宿主与 `domain`（Node 与 vscode 类型），`tsconfig.webview.json` 检查 `webview` 与 `domain`（DOM 类型）。`npm run typecheck` 两份都跑。

### 模块职责（V1 目标划分，按需取舍，不预先堆抽象）

| 位置                                      | 职责                                                                                                                                                                                                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/anchor.ts`                    | 锚点类型、块内线性插值、源码行与块内比例互转                                                                                                                                                                                                                                  |
| `src/domain/messages.ts`                  | 宿主与 webview 消息契约                                                                                                                                                                                                                                                       |
| `src/extension/view-switcher.ts`          | 双模式切换适配器：默认开启 `mdReader.reuseReadingTab` 时分发到每列共享常驻面板；设为 `false` 时使用严格原位单 Tab 的 `CustomTextEditorProvider`（`vscode.openWith` + 关闭旧 Tab / `workbench.action.reopenTextEditor` + 降级）；同时提供 `getActiveReadingDocumentUri()` 查询 |
| `src/extension/reading-render-host.ts`    | 两种阅读模式共用的渲染宿主：一次性缓存 `webview.css` / `webview.js`、复用 `render-cache.ts`、路径边界与图片/链接解析、以及 `AnchorFlushController`                                                                                                                            |
| `src/extension/reusable-reading-panel.ts` | 每列 1 个共享常驻 `WebviewPanel`（`mdReader.reusableReadingView`）：`retainContextWhenHidden: true`、跨文档复用并动态更新 `title` 与 `localResourceRoots`、维护 `mdReader.reusableReadingViewActive` context key                                                              |
| `src/extension/markdown-renderer.ts`      | markdown-it 渲染，注入 `data-line` / `data-line-end`，处理本地图片路径，识别 `mermaid` 代码块并返回 `hasMermaid`                                                                                                                                                              |
| `src/extension/webview-html.ts`           | 宿主初始化时缓存 `webview.css` / `webview.js`，内联生成带严格 CSP 与 nonce 的 HTML（含 `</style`、`</script`、`<!--` 转义），`<head>` 不再注入外链 `mermaid.js`，仅通过 `data-mermaid-src` 传递地址                                                                           |
| `src/extension/render-cache.ts`           | 渲染结果有界 LRU 缓存（默认上限 12 篇，每篇仅保留最新快照），按文档 URI、版本号、图片尺寸修订号、允许根目录与 webview URI 签名缓存                                                                                                                                            |
| `src/extension/reading-view-provider.ts`  | `CustomTextEditorProvider`：复用 `reading-render-host.ts`、同步文档变更、转发消息                                                                                                                                                                                             |
| `src/extension/anchor-store.ts`           | 按文档记录两侧最近锚点，供切换时恢复                                                                                                                                                                                                                                          |
| `src/webview/main.ts`                     | 接收渲染结果、计算当前锚点、处理双击与链接点击、稳定期锁定、触发 Mermaid 控制器                                                                                                                                                                                               |
| `src/webview/mermaid-renderer.ts`         | 按需加载离线 `dist/mermaid.js`、主题切换重绘（`MutationObserver`）、单块失败降级、渲染后触发 `realignLocked()`                                                                                                                                                                |

## 3. 已拍板的 V1 决策

### 3.1 原窗口一键切换

- 阅读视图由 `CustomTextEditorProvider` 提供，`viewType` 为 `mdReader.readingView`，`priority` 为 `option`，匹配 `*.md` 与 `*.markdown`。
- 入口：只提供编辑器右上角标题栏（`editor/title`）的切换按钮（Samuel-J 于 2026-12-19 决定先不用键盘快捷键）。插件不提供默认快捷键，`package.json` 不声明 `contributes.keybindings`。`mdReader.toggleView` 命令保留，供命令面板调用或用户自行绑定快捷键。
- 双模式开关（`mdReader.reuseReadingTab`，默认 `true`，修改立即生效）：
  - 默认开启（`true`）：每列保留最多 1 个常驻共享 `WebviewPanel`（`mdReader.reusableReadingView`，`retainContextWhenHidden: true`）。切入或切换文档时复用现有面板、更新 `panel.webview.options.localResourceRoots`，通过 `postMessage` 发送带渲染代次 `generation` 与 `documentUri` 的 `render` 替换正文与定位，不重建 iframe/Service Worker。宿主区分「已确认显示的文档」与「待确认目标文档」，对外查询（`getActiveSession` / `mdReader.getActiveDocumentUri` / 切回源码文档）与标题仅反映已确认绑定；Webview 在替换正文并回传 `renderAck` 后先重置上一篇定位锁定并应用新文档目标定位，再绑定图片与 Mermaid 回调。投递失败与 `renderAck` 超时进入统一恢复流程，同时校验 `documentUri` 与 `generation` 是否存在未确认在途渲染；恢复期间保持「恢复中」状态（对外查询返回 `undefined`），恢复成功后恢复正常，恢复多次仍失败时兜底重建该共享面板的 HTML（保留 `retainContextWhenHidden`）；面板再次可见或激活时若仍处于未确认或不一致状态则继续触发恢复。重新激活或可见时若文档已关闭或版本落后则自动重开/重绘（文件已删除时给出提示且不崩溃，提示等待期间若已切走则不再覆盖页面，若文件已恢复则立即重开并重新渲染）。切回源码时先冲刷锚点再 `showTextDocument`，不销毁面板；即使阅读途中关闭该开关，当前激活的共享阅读面板仍可正常切回源码。
  - 设为 `false`：使用严格原位单 Tab 的 `CustomTextEditorProvider`（`mdReader.readingView`）。
  - 协同轻接口：维护 context key `mdReader.reusableReadingViewActive`（共享阅读面板激活时为 `true`，失焦或关闭时为 `false`）；注册隐藏只读命令 `mdReader.getActiveDocumentUri`（不加入命令面板），激活任一阅读视图时返回当前文档 `vscode.Uri`，否则返回 `undefined`。
- 标题栏按钮同位置双图标切换（Samuel-J 于 2026-12-19 确认）：
  - Markdown 源码态（`resourceLangId == markdown && activeCustomEditorId != 'mdReader.readingView' && activeWebviewPanelId != 'mdReader.reusableReadingView'`）显示书本图标 `$(book)`，命令 `mdReader.openReadingView`，提示「Switch to Reading View」。
  - 阅读态（`activeCustomEditorId == 'mdReader.readingView' || activeWebviewPanelId == 'mdReader.reusableReadingView'`）在同一位置改为显示代码图标 `$(code)`，命令 `mdReader.openSourceView`，提示「Switch to Source View」。
  - 两个菜单项的显示条件互斥，同一时刻只出现一个；非 Markdown 文件两个都不显示。
  - `mdReader.openReadingView` 只执行源码 → 阅读，`mdReader.openSourceView` 只执行阅读 → 源码；两者与 `mdReader.toggleView` 共用同一个切换适配器。
- 靠左排序防折叠：两个 `editor/title` 菜单项的 `group` 都设为 `navigation@-1`，确保外显时排在标题栏导航区最左侧。Cursor 默认会把第三方扩展命令收进 `...` 菜单，用户可通过 `cursor.general.pinnedTitleActions` 或右键菜单固定到标题栏外层。
- 切换机制：
  - 源码 → 阅读：记录当前 `activeTabGroup` 中的原源码 Tab 及其索引 `originalIndex`，调用官方公开命令 `vscode.openWith(uri, 'mdReader.readingView', viewColumn)` 打开阅读视图；确认同列阅读视图 Tab 打开后关闭旧源码 Tab，若位置索引变化则尽力调用 `moveActiveEditor` 移回原位（失败静默兜底）。
  - 阅读 → 源码：优先调用 `workbench.action.reopenTextEditor` 原地替换回默认文本编辑器；若该命令不存在，则自动降级为 `vscode.openWith(uri, 'default', viewColumn)`，确认同列源码 Tab 打开后关闭旧阅读 Tab 并尽力还原 Tab 位置。
- 两侧共享同一个 `TextDocument`，未保存（dirty）的文件在阅读视图下只读不写回，切换失败或焦点变化时会中止并清理待恢复位置请求。

### 3.2 双向精准留位

- **源码 → 阅读**：按源码编辑器当前视口顶部行 `visibleRanges[0].start.line` 定位，不按光标行。阅读时常常只滚屏不移光标，按光标会跳回旧位置。
- **阅读 → 源码**：阅读态没有光标。webview 持续节流记录阅读基线（视口顶部向下约 15% 处）对应的源码位置；切回后把该位置对齐回源码视口的同一位置。
- **行号映射**：markdown-it 渲染时给每个块级节点注入 `data-line`（起始行），代码块、表格等多行块同时注入 `data-line-end`（结束行，不含）。块内部按线性比例插值，得到行号与像素位置的对应关系，不依赖粗粒度的标题对齐。插值函数放在 `src/domain/anchor.ts`，两侧共用。
- **防异步跳动**：图片、Mermaid、KaTeX 等元素晚于首屏加载完成，会撑高内容导致位置漂移。切入后的短暂稳定期内，webview 不上报滚动锚点；异步元素撑开后，按目标锚点重新对齐。
- **高度缓存**：按内容 hash 缓存已渲染元素的高度，再次切入时先用缓存高度预占位，减少跳动。V1 至少对图片做预占位；Mermaid 已支持按需离线渲染并在渲染完成后调用 `realignLocked()` 防抖动，KaTeX 与图表高度缓存属于后续版本。

### 3.3 双击段落回到源码

在阅读视图中双击任意段落（或其他块），直接切回源码，并把光标定位到该块对应的源码行。

### 3.4 切回时同步视口外光标

切回源码时，如果原光标已经不在当前阅读视口内，把光标移到阅读原位对应的行。否则用户一切回就按方向键或 `j`/`k`，视口会跳回旧光标处。原光标仍在视口内时不移动。

### 3.5 本地 Markdown 链接保持阅读态

阅读视图中点击指向本地 `.md` / `.markdown` 文件的相对链接时，打开目标文件并保持阅读态。带 `#锚点` 时定位到对应标题。外部链接交给 VS Code 按默认方式打开。

### 3.6 任务列表复选框只读

任务列表复选框（`- [ ]` / `- [x]`）只显示状态，不可点击修改。阅读视图不写回源码，保证零改写、零 Git diff 污染。

### 3.7 样式与边界

- 排版：居中单栏，栏宽 680–760px。
- 配色：跟随当前 VS Code 主题，使用 `--vscode-*` 主题变量。首屏直接使用主题背景色，切入时不闪白屏。
- 内容：GFM（表格、任务列表、删除线、自动链接）；代码块使用 `highlight.js` 做同步语法高亮，并提供一键复制；本地相对路径图片正常显示。
- 空文档：显示一句克制的空态提示，说明可以点击右上角按钮回到编辑，不留一片空白，不提快捷键。
- 未命名文档：语言模式为 Markdown 的未命名文档也能切换。
- 外部修改：阅读时文件被 `git pull` 或其他工具修改，自动刷新内容，并锁住当前阅读位置，不弹回顶部。
- 安全与提速：
  - `package.json` 增加 `onLanguage:markdown` 预激活事件；激活时构造 `ReadingViewProvider` 一次性读取并缓存 `dist/webview.css` 与 `dist/webview.js`，生成 HTML 时直接内联（转义 `</style`、`</script`、`<!--`），消除冷激活与 2 次 Service Worker 协议往返；读取失败时自动退回外链。`ViewSwitcher` 缓存 `getCommands(true)` 结果，避免每次切换拉取全量命令表。
  - Mermaid v13 单独打包为离线 `dist/mermaid.js`（`startOnLoad: false`、`securityLevel: 'strict'`）。无论文档是否含 Mermaid，`<head>` 都不再注入外链 `mermaid.js` `<script>` 标签，避免阻塞 `window.load` 触发 Cursor `pending-frame` 最长 200ms 隐藏等待；仅当存在 `.md-mermaid` 容器时，webview 在 `window.load` 之后（若 `readyState === 'complete'` 则让出一次帧/微任务）才读取 `data-mermaid-src` 动态创建带 `nonce` 的 `<script>` 按需加载。不含 Mermaid 的文档保持零监听、零加载；加载失败自动移除失败节点以支持重试。主题随 `body` class（`vscode-dark` / `vscode-high-contrast` / `vscode-light` / `vscode-high-contrast-light`）自动重绘，单块语法错误降级为原始代码和错误提示。
  - 图片默认输出 `loading="lazy"` 和 `decoding="async"`，防止大图或多图阻塞首屏 `window.load`；视口外图片在滚入前不触发加载与尺寸上报，已缓存尺寸仍直接写入 `width`/`height`。
  - `render-cache.ts` 对渲染后的正文 HTML 与 `hasMermaid` 做有界 LRU 缓存（上限 12 篇，每篇只保留一份最新快照）。经核查 Cursor 桌面端 `webview.asWebviewUri` 由 `(uri, remoteInfo)` 决定、不含面板 UUID，缓存键仍额外纳入 `webview.cspSource` 与文档 `asWebviewUri` 签名，同时绑定 `uri`、`document.version`、`imageDimensionsVersion` 与允许根目录集合；文档关闭或工作区文件夹变化时主动失效，防止跨面板或过期 URI 复用。
  - CSP 策略：`default-src 'none'; img-src ${cspSource} https: data:; style-src ${cspSource} 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}';`。由于 Mermaid v13 会在生成的 `<svg>` 上输出内联 `style="..."` 属性（并在部分场景生成 `<style>` 子元素），且 CSP 中同时存在 `'nonce-...'` 与 `'unsafe-inline'` 时浏览器会忽略 `'unsafe-inline'`，因此保留 `style-src` 的 `nonce` 保护 `<style>` 标签，仅用 `style-src-attr 'unsafe-inline'` 最小放行 SVG 内联 `style` 属性，并在插入 DOM 前给 Mermaid SVG 内的 `<style>` 补上页面 `nonce`；严禁外网脚本与样式。
  - markdown-it 关闭原始 HTML（`html: false`）；本地资源只通过 `webview.asWebviewUri` 暴露，`localResourceRoots` 包含插件 `dist`、文档所在目录，以及当前文档所属工作区的根目录（文档不属于任何工作区时只保留前两项）。

## 4. 切换与留位流程

```
源码编辑器                         阅读视图
    |  切换（记录 visibleRanges[0].start.line）  |
    | ---------------------------------------> |
    |        渲染 + data-line，按锚点滚动        |
    |        稳定期结束后允许上报锚点            |
    |                                          | 滚动时节流上报阅读基线锚点
    |  切换（取最近上报的锚点）                  |
    | <--------------------------------------- |
    |  对齐视口；必要时同步光标                  |
```

## 5. 已知风险

- `workbench.action.reopenTextEditor` 与 `moveActiveEditor` 属于内置 workbench 命令，未来版本可能调整。应对：适配器集中处理，`workbench.action.reopenTextEditor` 不可用时自动降级为 `vscode.openWith(..., 'default', viewColumn)` + 关闭旧 Tab，`moveActiveEditor` 仅用于尽力还原 Tab 位置，失败不影响切换主流程。
- 插件不占用默认快捷键，因此不存在与 VS Code「显示问题面板」（`cmd+shift+m`）冲突的问题。
- `highlight.js` 会增大 `dist/extension.cjs` 体积，打包时确认只引入需要的部分。

## 6. 后续版本

- V2：KaTeX，异步高度缓存完善，轻量浮动目录，文内链接体验完善。
- V3：字号、栏宽、自定义 CSS 调节，打印或导出。

## 7. 第 2 轮决定与修复（Samuel-J 于 2026-12-19 拍板）

### 7.1 相对图片放宽到工作区根目录

- `localResourceRoots` 包含：插件 `dist`、文档所在目录、当前文档所属的 `workspaceFolder` 根目录（若文档属于某个工作区；无工作区时只保留前两项）。未命名文档不加入本地目录。
- 允许的根目录集合：文档所在目录，加上所属工作区根目录（如有）。
- `resolveRelativeUri` 解析相对路径后做边界检查：解析结果必须位于允许的根目录之内（按路径段比较，不能只比较字符串前缀），否则拒绝。这样 `../assets/a.png` 这类指向文档目录之外、但仍在工作区内的图片可以显示，跳出工作区的路径不会被放行。
- 本地文件链接（包括相对 `.md` 链接）使用同一套边界检查。
- 图片解析失败或被拒绝时，不保留原始无效 `src`，改为不输出 `src` 或显示替代文本，避免浏览器请求无效地址。

### 7.2 代码块语法高亮

- 使用 `highlight.js`（Samuel-J 已批准安装这一项依赖）。
- 在 `markdown-renderer.ts` 中对带语言标记的代码块做同步高亮，不引入异步加载，避免布局抖动。
- 未标注语言或语言未知时，安全降级为转义后的纯文本。
- 高亮输出必须是已转义的 HTML，不能让代码内容变成可执行标记。
- `styles.css` 提供跟随 VS Code 暗色和亮色主题的高亮配色，可使用 `body.vscode-dark`、`body.vscode-light`、`body.vscode-high-contrast` 等主题类。
- 保留语言标签和一键复制按钮；复制内容仍是原始代码文本。

### 7.3 不提供默认快捷键

- 删除 `package.json` 中的 `contributes.keybindings`。
- 保留 `mdReader.toggleView` 命令，供命令面板或用户自行绑键。
- 空文档提示改为提示点击右上角按钮，不再提快捷键。

### 7.4 第 1 轮复核确认需修复的问题

1. **M2 切回源码不丢最新阅读位置**：带 `#标题` 锚点打开阅读视图后，立即上报初始位置；稳定期结束时补报一次当前锚点；切回源码前冲刷尚未发送的节流上报，宿主不能读到过期锚点或误回到第 0 行。
2. **m2 行号往返差 1 行**：修复 `src/domain/anchor.ts` 中浮点误差配合 `Math.floor` 导致的往返偏差，并补充遍历块跨度 1–400 的往返一致性单元测试。
3. **M5 区分程序定位滚动与用户滚动**：修正 80ms 静默期误吞真实用户滚动、`touchstart` 未发生滚动就解除定位锁定、450ms 稳定期后迟到的程序滚动被当成用户滚动这三个缺口。
4. **B1 + M1 切换竞态与失效恢复请求**：切换加防重入；`await hasCommand(...)` 之后重新校验活动编辑器和目标文档；待恢复位置请求绑定目标编辑器组或设置超时失效，切换失败时主动清理，避免分屏串位或失败后重新打开时误恢复。
5. **m3 混合列表项目符号**：只隐藏任务列表项（含复选框的 `<li>`）的项目符号，同一列表中的普通 `<li>` 保持项目符号。
