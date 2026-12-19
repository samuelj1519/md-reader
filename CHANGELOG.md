# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-19

### Added

- Offline Mermaid v13 diagrams, bundled as `dist/mermaid.js` and loaded on demand only for documents that contain Mermaid diagrams.
- Reading tab mode setting `mdReader.reuseReadingTab`, enabled by default. When enabled, each editor column keeps one reusable reading tab, so switching between reading and source or between Markdown documents reuses the loaded tab. Set it to `false` for the strict in-place single-tab Custom Editor. Changes take effect immediately.
- Hidden read-only command `mdReader.getActiveDocumentUri`, which returns the Markdown document shown in the active reading view, so other extensions such as LinguaLens can act on it.

### Changed

- The reading view assets (`webview.css` and `webview.js`) are inlined into the webview HTML, and the extension pre-activates on Markdown files.
- Rendered Markdown is kept in a small cache to speed up repeated switches.
- Images load lazily, and previously measured image sizes are reused to reduce layout shifts.
- The title bar buttons are placed at the left of the title bar navigation area (`navigation@-1`).
- `npm run package` no longer passes `--allow-missing-repository`, because `package.json` now declares the repository.

## [0.1.0] - 2026-12-19

### Added

- Initial release: toggle the current Markdown document into a read-only reading view in the same editor tab and back to the source editor, keeping the reading position.
- Title bar buttons to switch to the reading view (book icon) and back to the source (code icon).
- Double-click a block in the reading view to return to the source at the corresponding line.
- Syntax highlighting for fenced code blocks with `highlight.js`, including a copy button.
- GitHub Flavored Markdown rendering, local images inside the workspace, and local Markdown links that open in the reading view.
- Task list checkboxes are read-only.
