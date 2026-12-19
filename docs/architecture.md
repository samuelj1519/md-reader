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
  webview.js    阅读视图产物（IIFE）
  webview.css   阅读视图样式
```

依赖方向由 `.dependency-cruiser.cjs` 强制：

- `domain` 只能依赖 `domain`，不能依赖 `vscode` 或 Node 内置模块。
- `extension` 可以依赖 `domain`，不能依赖 `webview`。
- `webview` 可以依赖 `domain`，不能依赖 `vscode`、Node 内置模块或 `extension`。
- 宿主与 webview 之间只通过 `postMessage` 通信，消息类型定义放在 `src/domain/`。

`npm run check:guardrails` 用反向测试数据确认这些规则确实会拦截违规引用。

TypeScript 分两份配置：`tsconfig.json` 检查宿主与 `domain`（Node 与 vscode 类型），`tsconfig.webview.json` 检查 `webview` 与 `domain`（DOM 类型）。`npm run typecheck` 两份都跑。

### 模块职责（V1 目标划分，按需取舍，不预先堆抽象）

| 位置                                     | 职责                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| `src/domain/anchor.ts`                   | 锚点类型、块内线性插值、源码行与块内比例互转                           |
| `src/domain/messages.ts`                 | 宿主与 webview 消息契约                                                |
| `src/extension/view-switcher.ts`         | 原位切换适配器：探测内部命令、执行切换、不可用时降级提示               |
| `src/extension/markdown-renderer.ts`     | markdown-it 渲染，注入 `data-line` / `data-line-end`，处理本地图片路径 |
| `src/extension/reading-view-provider.ts` | `CustomTextEditorProvider`：生成 HTML、同步文档变更、转发消息          |
| `src/extension/anchor-store.ts`          | 按文档记录两侧最近锚点，供切换时恢复                                   |
| `src/webview/main.ts`                    | 接收渲染结果、计算当前锚点、处理双击与链接点击、稳定期锁定             |

## 3. 已拍板的 V1 决策

### 3.1 原窗口一键切换

- 阅读视图由 `CustomTextEditorProvider` 提供，`viewType` 为 `mdReader.readingView`，`priority` 为 `option`，匹配 `*.md` 与 `*.markdown`。
- 入口：编辑器右上角标题栏的切换按钮，加一个统一快捷键（macOS `cmd+shift+m`，其他平台 `ctrl+shift+m`）。同一个键在源码态和阅读态之间往返。按钮和快捷键只在 Markdown 文档或阅读视图激活时生效。
- 切换机制：
  - 源码 → 阅读：`reopenActiveEditorWith`，参数为 `mdReader.readingView`。
  - 阅读 → 源码：`workbench.action.reopenTextEditor`。
- 这样在原 Tab 位置直接替换，不改变 Tab 顺序；两侧共享同一个 `TextDocument`，未保存（dirty）的文件也不会弹出保存确认框。
- 不用公开的 `vscode.openWith` 加关闭旧 Tab：会闪烁，且对未保存文件弹保存确认框。
- `reopenActiveEditorWith` 尚未进入公开 API（[vscode#169921](https://github.com/microsoft/vscode/issues/169921)）。因此切换逻辑单独放在一个适配器里：切换前用 `vscode.commands.getCommands(true)` 探测命令是否存在；不存在时不执行切换，给出一条说明原因的提示，并告知可以用编辑器的「Reopen Editor With...」手动打开阅读视图。

### 3.2 双向精准留位

- **源码 → 阅读**：按源码编辑器当前视口顶部行 `visibleRanges[0].start.line` 定位，不按光标行。阅读时常常只滚屏不移光标，按光标会跳回旧位置。
- **阅读 → 源码**：阅读态没有光标。webview 持续节流记录阅读基线（视口顶部向下约 15% 处）对应的源码位置；切回后把该位置对齐回源码视口的同一位置。
- **行号映射**：markdown-it 渲染时给每个块级节点注入 `data-line`（起始行），代码块、表格等多行块同时注入 `data-line-end`（结束行，不含）。块内部按线性比例插值，得到行号与像素位置的对应关系，不依赖粗粒度的标题对齐。插值函数放在 `src/domain/anchor.ts`，两侧共用。
- **防异步跳动**：图片、Mermaid、KaTeX 等元素晚于首屏加载完成，会撑高内容导致位置漂移。切入后的短暂稳定期内，webview 不上报滚动锚点；异步元素撑开后，按目标锚点重新对齐。
- **高度缓存**：按内容 hash 缓存已渲染元素的高度，再次切入时先用缓存高度预占位，减少跳动。V1 至少对图片做预占位；Mermaid 与 KaTeX 属于 V2。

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
- 内容：GFM（表格、任务列表、删除线、自动链接）；代码块语法高亮，并提供一键复制；本地相对路径图片正常显示。
- 空文档：显示一句克制的空态提示，说明可以按快捷键回到编辑，不留一片空白。
- 未命名文档：语言模式为 Markdown 的未命名文档也能切换。
- 外部修改：阅读时文件被 `git pull` 或其他工具修改，自动刷新内容，并锁住当前阅读位置，不弹回顶部。
- 安全：webview 启用严格 CSP 与 nonce；markdown-it 关闭原始 HTML（`html: false`）；本地资源只通过 `webview.asWebviewUri` 暴露，`localResourceRoots` 限定在插件 `dist` 和文档所在目录。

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

- `reopenActiveEditorWith` 是内部命令，未来版本可能改名或移除。应对：适配器集中处理，做命令探测和降级提示。
- `cmd+shift+m` 是 VS Code 默认的「显示问题面板」快捷键。插件快捷键只在 Markdown 编辑器或阅读视图激活时生效，此时会覆盖默认行为；其他文件不受影响。如需调整，改 `package.json` 的 `keybindings`。
- 代码高亮库属于新增依赖，需要 Samuel-J 同意后再加。V1 可以先不引入第三方高亮库。

## 6. 后续版本

- V2：KaTeX、Mermaid，异步高度缓存与防抖动完善，轻量浮动目录，文内链接体验完善。
- V3：字号、栏宽、自定义 CSS 调节，打印或导出。
