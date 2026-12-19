# V1 任务卡：md-reader 阅读视图

执行者：agy。完成后由 codex 独立复核。

开始前先读 `AGENTS.md`、`docs/architecture.md`，再看当前代码骨架。

## 1. 目标

在现有骨架上实现 V1，达到以下效果：

1. 在 Markdown 源码编辑器中点右上角标题栏按钮，当前 Tab 原位切换为阅读视图。
2. 在阅读视图中再点同一位置的按钮，原位切回源码编辑器，视口停在刚才读到的位置。
3. 切换不新开 Tab，不改变 Tab 顺序，未保存文件不弹保存确认框。

## 2. 范围

按 `docs/architecture.md` 第 3 节实现：

1. **原位切换**：实现独立的切换适配器。切入调用 `reopenActiveEditorWith`（`mdReader.readingView`），切回调用 `workbench.action.reopenTextEditor`。先探测命令是否存在，不存在时不切换，并提示原因和手动打开方式。
   - **标题栏按钮（补充要求）**：同步修改 `package.json` 的 `contributes` 和命令注册。
     - 新增命令 `mdReader.openReadingView`（标题「MD Reader: Switch to Reading View」，图标 `$(book)`）和 `mdReader.openSourceView`（标题「MD Reader: Switch to Source View」，图标 `$(code)`），并在宿主中注册：前者只做源码 → 阅读，后者只做阅读 → 源码，共用切换适配器。
     - `editor/title` 改为两个互斥菜单项：`mdReader.openReadingView` 的 `when` 为 `resourceLangId == markdown && activeCustomEditorId != mdReader.readingView`；`mdReader.openSourceView` 的 `when` 为 `activeCustomEditorId == mdReader.readingView`。不再用 `mdReader.toggleView` 作为标题栏按钮。
     - 两个菜单项的 `group` 都设为 `navigation@1`。
     - 不提供默认快捷键（见第 6 节）；`mdReader.toggleView` 仅保留为命令。
     - 非 Markdown 文件不显示任何一个按钮。
2. **双向留位**：
   - 源码 → 阅读：以 `visibleRanges[0].start.line` 为目标。
   - 阅读 → 源码：以阅读基线（视口顶部向下约 15%）反推出的源码位置为目标，对齐到源码视口同一位置。
   - 渲染时给块级节点注入 `data-line`，多行块同时注入 `data-line-end`；块内线性插值。
   - 切入后的稳定期内不让滚动上报覆盖目标锚点；图片加载完成后按目标锚点重新对齐。至少为图片预留尺寸，避免加载后跳动。
3. **双击回源码**：阅读视图中双击块，切回源码并把光标放到该块对应行。
4. **光标同步**：切回源码时，若原光标不在当前视口内，把光标移到阅读原位对应行；在视口内则不动。
5. **本地 Markdown 链接**：阅读视图中点击本地 `.md` / `.markdown` 相对链接，以阅读态打开目标文件；带标题锚点时定位到标题。外部链接用 VS Code 默认方式打开。
6. **复选框只读**：任务列表复选框不可修改，阅读视图不写回源码。
7. **样式与边界**：
   - 居中单栏，栏宽 680–760px；跟随 VS Code 主题；首屏使用主题背景色，不闪白屏。
   - GFM：表格、任务列表、删除线、自动链接。
   - 代码块一键复制。语法高亮按第 6 节使用 `highlight.js`。
   - 本地相对路径图片正常显示。
   - 空文档显示空态提示；语言为 Markdown 的未命名文档可以切换。
   - 文档被外部修改时刷新阅读内容，并保持当前阅读位置。
   - 保持严格 CSP，markdown-it 不启用原始 HTML。

不在 V1 范围：KaTeX、Mermaid、浮动目录、字号栏宽调节、导出。

## 3. 禁止事项

- 不写回源码。阅读视图不得调用任何修改文档的编辑操作。
- 不执行 `git commit`、`git push`、`git reset`、`git checkout`、`git stash`。
- 不新增或升级依赖，不改 lockfile。确有需要时停下来说明理由。
- 不放宽 `tsconfig*.json`、`.oxlintrc.json`、`.dependency-cruiser.cjs` 的规则，不用 `@ts-ignore` 或无说明的类型断言绕过检查。
- 不破坏分层：`src/domain/` 保持纯逻辑；宿主与 webview 不互相引用。
- 先删后加，不堆多余抽象：骨架中的占位提示（`MD Reader: reading view is not implemented yet.`）和占位代码在实现后删除。
- 不修改本仓库以外的文件。

## 4. 测试与验证

1. `src/domain/` 的纯逻辑要有完整单元测试，至少覆盖：
   - 块内插值：行号 → 比例 → 行号的往返，块首、块尾、空块、越界比例。
   - 查找块：命中块、落在块间空行、位于首块之前、位于末块之后。
   - 阅读基线换算和消息契约的解析或校验（如有）。
2. 以下命令全部通过：
   - `npm run check`
   - `npm run build`
   - `npm run package`，并确认生成 `md-reader-0.1.0.vsix`
   - `npm run check:full`
   - `npm run check:guardrails`
3. 能在 VS Code 扩展开发宿主中手动验证时，逐项记录结果；不能运行图形界面时，明确写出哪些项未实测，不要写成已通过。手动验证项：
   - 源码 ↔ 阅读往返，Tab 不新增、顺序不变。
   - 未保存文件切换不弹保存确认框。
   - 长文档中段切换，往返后位置一致，无明显跳动。
   - 双击段落回到对应源码行。
   - 切回后原光标在视口外时，光标移到阅读原位。
   - 本地 `.md` 链接以阅读态打开。
   - 复选框点击不改变文件。
   - 空文档、未命名 Markdown 文档。
   - 外部修改后位置保持。

## 5. 交付

完成后在回复中写明：

- 改动文件列表和每个文件的职责。
- 各条验证命令的实际结果。
- 手动验证结果，或未实测的项目及原因。
- 已知限制和需要 Samuel-J 决定的事项。

不要提交代码，保留工作区改动，供 codex 复核 diff。

## 6. 第 2 轮任务：修复与迭代

Samuel-J 于 2026-12-19 拍板。详细设计见 `docs/architecture.md` 第 7 节。

### 6.1 新决定

1. **相对图片放宽到工作区根目录**：`localResourceRoots` 包含插件 `dist`、文档所在目录和当前文档所属工作区根目录（无工作区时只保留前两项）。`resolveRelativeUri` 加路径边界检查，按路径段判断，禁止跳出允许的根目录；本地文件链接同样检查。图片解析失败或被拒绝时不残留原始无效 `src`。补充边界检查的单元测试（同目录、子目录、`../` 仍在工作区内、跳出工作区、无工作区）。
2. **代码块语法高亮**：`highlight.js` 已由工程师安装，不要再安装或升级依赖。在 `markdown-renderer.ts` 中对带语言标记的代码块同步高亮；未知语言或未标注语言时降级为转义纯文本。`styles.css` 提供跟随 VS Code 暗色、亮色和高对比主题的配色。保留语言标签和一键复制按钮。补充高亮和降级的单元测试。
3. **移除默认快捷键**：删除 `package.json` 中的 `contributes.keybindings`，保留 `mdReader.toggleView` 命令。空文档提示改为提示点击右上角按钮。同步清理代码中只为快捷键提示服务的逻辑。

### 6.2 必须修复的复核问题

1. **M2**：带 `#标题` 锚点打开阅读视图后立即上报初始位置；稳定期结束时补报一次当前锚点；切回源码前冲刷未发送的节流上报，不让宿主读到过期锚点或误回到第 0 行。
2. **m2**：修复 `src/domain/anchor.ts` 行号与比例往返差 1 行的问题，补充遍历块跨度 1–400 的往返一致性单元测试。
3. **M5**：准确区分程序定位滚动与用户滚动，修正 80ms 静默期误吞用户滚动、`touchstart` 误解锁、450ms 后迟到程序滚动被误判的问题。
4. **B1 + M1**：切换加防重入，`await hasCommand(...)` 后重新校验活动编辑器和目标文档；待恢复位置请求绑定目标编辑器组或超时失效，切换失败时主动清理。
5. **m3**：只隐藏任务列表项的项目符号，同一列表中的普通列表项保留项目符号。

### 6.3 约束与验证

- 约束同第 3 节：不写回源码，不 commit、不 push，不再新增或升级依赖，不放宽检查规则，保持分层。
- 验证同第 4 节：`npm run check`、`npm run build`、`npm run package`（确认生成 `md-reader-0.1.0.vsix`）、`npm run check:full`、`npm run check:guardrails` 全部通过。
- 交付时逐项说明 6.1 和 6.2 的落实情况和对应测试；界面项未实测的要明确写出。
