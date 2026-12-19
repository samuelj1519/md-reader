# MD Reader

VS Code extension that toggles the current Markdown document into a reading view in the same editor tab, and back to the source editor, keeping the reading position.

Status: project scaffold. V1 is not implemented yet. See `docs/architecture.md` for the design and `docs/v1-task.md` for the V1 task card.

## Scripts

| Command                    | Purpose                                                                    |
| -------------------------- | -------------------------------------------------------------------------- |
| `npm run check`            | Typecheck (host and webview), typed oxlint, architecture rules, unit tests |
| `npm run build`            | Bundle `dist/extension.cjs`, `dist/webview.js`, `dist/webview.css`         |
| `npm run watch`            | Rebuild on change                                                          |
| `npm run package`          | Build and produce `md-reader-<version>.vsix`                               |
| `npm run check:full`       | `check` plus format check, knip, type tests, coverage, build               |
| `npm run check:guardrails` | Negative probes proving the layer rules still reject violations            |

## Project layout

- `src/domain/`: pure logic (scroll anchors, line mapping). No `vscode`, DOM, or Node built-ins.
- `src/extension.ts`, `src/extension/`: Extension Host (Node, VS Code API).
- `src/webview/`: browser code inside the reading view.

## License

MIT
