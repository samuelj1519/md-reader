import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Cached webview CSS and JS payloads read once from disk on host initialization. */
export interface CachedWebviewAssets {
  readonly css: string | null;
  readonly js: string | null;
}

/** Inputs required to construct the reading view webview HTML shell. */
export interface BuildWebviewHtmlOptions {
  readonly cspSource: string;
  readonly nonce: string;
  readonly body: string;
  readonly initialAttrs: string;
  readonly styleUri: string;
  readonly scriptUri: string;
  readonly mermaidUri: string;
  readonly assets: CachedWebviewAssets;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Prevents embedded CSS from prematurely closing its enclosing `<style>` tag. */
export function escapeInlineCss(css: string): string {
  return css.replaceAll(/<\/(style)/gi, '<\\/$1');
}

/** Prevents embedded JS from closing its enclosing `<script>` tag or opening HTML comments. */
export function escapeInlineScript(js: string): string {
  return js.replaceAll(/<\/(script)/gi, '<\\/$1').replaceAll('<!--', '<\\!--');
}

function readAssetFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/** Loads `webview.css` and `webview.js` independently, returning `null` per file on failure. */
export function loadWebviewAssets(distDirFsPath: string): CachedWebviewAssets {
  return {
    css: readAssetFile(join(distDirFsPath, 'webview.css')),
    js: readAssetFile(join(distDirFsPath, 'webview.js')),
  };
}

/**
 * Builds the reading view HTML with strict CSP and inlined CSS/JS (falling back to external URIs).
 * Mermaid runtime is never injected in `<head>`; the webview loads `data-mermaid-src` dynamically
 * after `window.load` only when `.md-mermaid` blocks are present.
 */
export function buildWebviewHtml(options: BuildWebviewHtmlOptions): string {
  const cspSource = escapeAttr(options.cspSource);
  const nonce = escapeAttr(options.nonce);
  const styleUri = escapeAttr(options.styleUri);
  const scriptUri = escapeAttr(options.scriptUri);
  const mermaidUri = escapeAttr(options.mermaidUri);

  const csp =
    `default-src 'none'; ` +
    `img-src ${cspSource} https: data:; ` +
    `style-src ${cspSource} 'nonce-${nonce}'; ` +
    `style-src-attr 'unsafe-inline'; ` +
    `script-src 'nonce-${nonce}';`;

  const styleTag =
    options.assets.css !== null
      ? `<style nonce="${nonce}">${escapeInlineCss(options.assets.css)}</style>`
      : `<link rel="stylesheet" href="${styleUri}">`;

  const scriptTag =
    options.assets.js !== null
      ? `<script nonce="${nonce}">${escapeInlineScript(options.assets.js)}</script>`
      : `<script nonce="${nonce}" src="${scriptUri}"></script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  ${styleTag}
  <title>MD Reader</title>
</head>
<body>
  <main id="md-reader-root" data-mermaid-src="${mermaidUri}"${options.initialAttrs}>${options.body}</main>
  ${scriptTag}
</body>
</html>`;
}
