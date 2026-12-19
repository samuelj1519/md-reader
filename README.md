# MD Reader

MD Reader is a VS Code and Cursor extension that turns the current Markdown document into a clean, read-only reading view and switches it back to the source editor, keeping your place in both directions.

## Features

- **Clean, read-only reading view.** Rendered Markdown in a centered single column that follows your editor theme. The reading view never writes back to the source file, so the file and its Git diff stay untouched. Task list checkboxes are displayed but cannot be toggled.
- **Two reading modes.**
  - **Reusable reading tab (default).** Each editor column keeps at most one retained reading tab. The first switch into the reading view in a column creates it; after that, switching between reading and source, or opening another Markdown document in reading mode in the same column, reuses the loaded tab and only replaces its content, which makes later switches fast.
  - **Strict in-place single tab.** When `mdReader.reuseReadingTab` is set to `false`, the source tab is replaced in place by a Custom Editor reading view (`mdReader.readingView`) in the same tab position, and switching back replaces it with the source editor again.
- **Keeps your place.** Switching to the reading view starts at the line at the top of the source viewport. Switching back aligns the source viewport with what you were reading. If the cursor was outside the visible area, it moves to the line you were reading, so the next cursor movement does not jump back.
- **Double-click to edit.** Double-click any block in the reading view to return to the source with the cursor on the corresponding line.
- **Offline Mermaid diagrams and syntax highlighting.** Mermaid v13 is bundled with the extension and loaded on demand only for documents that contain Mermaid diagrams; no network access is needed. Fenced code blocks are highlighted with `highlight.js` and have a copy button.
- **GitHub Flavored Markdown.** Tables, task lists, strikethrough, and autolinks. Local images are shown, including relative paths such as `../assets/a.png` that stay inside the workspace. Raw HTML in Markdown is not rendered.
- **Local Markdown links stay in reading mode.** Clicking a relative link to a local `.md` or `.markdown` file opens the target in the reading view, and a `#heading` fragment scrolls to that heading. External links open the usual way.
- **Live refresh.** If the file changes on disk while you are reading, for example after `git pull`, the reading view refreshes and keeps the current reading position.
- **Works with LinguaLens.** [LinguaLens](https://github.com/samuelj1519/lingua-lens) shows its document translation button in the editor title bar while an MD Reader reading view is active, in both reading modes, and translates the document shown in that view.

## Usage

1. Open a Markdown file (`.md` or `.markdown`).
2. Click the book icon (**MD Reader: Switch to Reading View**) in the editor title bar to switch to the reading view.
3. Click the code icon (**MD Reader: Switch to Source View**) in the same position, or double-click a block, to return to the source editor.

The extension does not define a default keyboard shortcut. **MD Reader: Toggle Reading View** (`mdReader.toggleView`) is available in the Command Palette and can be bound to a key of your choice.

### Cursor title bar

Cursor puts third-party editor title actions in the `...` overflow menu by default. To keep the MD Reader buttons visible in the title bar, right-click the action in the `...` menu and unhide it, or add the commands to `cursor.general.pinnedTitleActions` in your `settings.json`:

```json
{
  "cursor.general.pinnedTitleActions": [
    "mdReader.openReadingView",
    "mdReader.openSourceView",
    "linguaLens.translateDocument"
  ]
}
```

`linguaLens.translateDocument` is only needed if you use LinguaLens. The buttons are placed at the left of the title bar navigation area.

## Settings

| Setting                    | Type    | Default | Description                                                                                                                                                                                                                       |
| -------------------------- | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mdReader.reuseReadingTab` | boolean | `true`  | Keep one reusable reading tab per editor column for fast back-and-forth switching. Set to `false` to use the strict in-place single-tab Custom Editor instead. The change takes effect immediately, without reloading the window. |

## Installation

Install from a `.vsix` file:

```bash
cursor --install-extension md-reader-0.2.0.vsix
# or, in VS Code
code --install-extension md-reader-0.2.0.vsix
```

Then run **Developer: Reload Window**.

## Development

Requires Node.js `>=24.2.0` (see `.node-version`).

```bash
npm install
npm run check      # typecheck, lint, architecture rules, unit tests
npm run build      # bundle dist/extension.cjs, dist/webview.js, dist/webview.css, dist/mermaid.js
npm run package    # build and produce md-reader-<version>.vsix
```

| Command                    | Purpose                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `npm run check`            | Typecheck (host and webview), typed oxlint, architecture rules, unit tests            |
| `npm run build`            | Bundle `dist/extension.cjs`, `dist/webview.js`, `dist/webview.css`, `dist/mermaid.js` |
| `npm run watch`            | Rebuild on change                                                                     |
| `npm run package`          | Build and produce `md-reader-<version>.vsix`                                          |
| `npm run check:full`       | `check` plus format check, knip, type tests, coverage, build                          |
| `npm run check:guardrails` | Negative probes proving the layer rules still reject violations                       |

### Project layout

- `src/domain/`: pure logic (scroll anchors, line mapping, message contracts). No `vscode`, DOM, or Node built-ins.
- `src/extension.ts`, `src/extension/`: Extension Host (Node, VS Code API).
- `src/webview/`: browser code inside the reading view.

See [docs/architecture.md](./docs/architecture.md) for the design (in Chinese) and [CONTRIBUTING.md](./CONTRIBUTING.md) for the contribution workflow. Changes are listed in [CHANGELOG.md](./CHANGELOG.md).

## Third-party software

The packaged extension bundles [markdown-it](https://github.com/markdown-it/markdown-it) (MIT), [highlight.js](https://github.com/highlightjs/highlight.js) (BSD-3-Clause), and [Mermaid](https://github.com/mermaid-js/mermaid) (MIT).

## License

[MIT](./LICENSE) © 2026 Samuel-J
