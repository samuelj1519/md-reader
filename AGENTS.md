# Agent instructions

Confirm repository, branch, scope, and existing changes before editing. Preserve unrelated work.

md-reader is a VS Code extension: toggle the current Markdown document into a reading view in the same editor tab, and back, keeping the reading position. Product decisions are in `docs/architecture.md`; the current implementation card is `docs/v1-task.md`.

## 1. Repository map & boundaries

- `src/domain/` — Pure logic (scroll anchors, line mapping, message contracts). No `vscode`, no DOM, no Node built-ins, no imports from other layers.
- `src/extension.ts` & `src/extension/` — Extension Host (Node). Owns VS Code APIs, view switching, Markdown rendering, and webview HTML. May import `src/domain/`. Must not import `src/webview/`.
- `src/webview/` — Browser code running inside the webview. May import `src/domain/`. Must not import `vscode`, Node built-ins, or `src/extension/`.
- Host and webview communicate only through `postMessage` messages whose shapes live in `src/domain/`.
- `dist/` — Build output: `extension.cjs` (host), `webview.js` and `webview.css` (webview).

## 2. Definition of Done (DoD)

- Autofix formatting and lint: `npm run fix`
- Fast iteration check (seconds, offline): `npm run check` (`typecheck` for host and webview, typed `oxlint`, architecture, unit tests)
- Build both bundles: `npm run build`
- Package check: `npm run package` (produces `md-reader-<version>.vsix`)
- Single delivery check (offline): `npm run check:full` (`check`, `format:check`, `knip`, type tests, coverage report, `build`)
- Guardrail negative-probe check (after config/toolchain edits): `npm run check:guardrails`

## 3. Human approval red lines

Ask before: adding/upgrading dependencies or lockfiles; changing contributed commands, view types, or message contracts; weakening `tsconfig*`, `.oxlintrc.json`, or `.dependency-cruiser.cjs`; running `git commit`, `git push`, release, or destructive operations.

Product invariants: the reading view never writes back to the Markdown source (task list checkboxes are read-only), so the file and its Git diff stay untouched.

## 4. On-demand docs

- Product design and decisions → `docs/architecture.md`
- Current implementation task → `docs/v1-task.md`
- Writing non-lintable TypeScript patterns or suppressions → `docs/typescript.md`
- Worktrees, independent review, or verification records → `docs/verification.md` & `docs/templates/task-record.md`
