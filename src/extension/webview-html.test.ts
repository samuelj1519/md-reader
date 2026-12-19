import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildWebviewHtml,
  escapeInlineCss,
  escapeInlineScript,
  loadWebviewAssets,
} from './webview-html.ts';

function baseOptions() {
  return {
    cspSource: 'vscode-webview://source',
    nonce: 'abc123nonce',
    body: '<p data-line="0">Hello</p>',
    initialAttrs: ' data-initial-line="5"',
    styleUri: 'vscode-webview://ext/dist/webview.css',
    scriptUri: 'vscode-webview://ext/dist/webview.js',
    mermaidUri: 'vscode-webview://ext/dist/mermaid.js',
    assets: {
      css: 'body { color: red; }',
      js: 'console.log("ok");',
    },
  };
}

function readPackageJson(): Record<string, unknown> {
  const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('package.json must be an object');
  }
  return parsed as Record<string, unknown>;
}

describe('inline escaping helpers', () => {
  it('escapes closing style tags case-insensitively', () => {
    expect(escapeInlineCss('a::after{content:"</style></STYLE>"}')).toBe(
      'a::after{content:"<\\/style><\\/STYLE>"}',
    );
  });

  it('escapes closing script tags and HTML comment openers', () => {
    expect(escapeInlineScript('const x = "</script></SCRIPT><!--hi";')).toBe(
      'const x = "<\\/script><\\/SCRIPT><\\!--hi";',
    );
  });
});

describe('buildWebviewHtml', () => {
  it('inlines CSS and JS with nonce and keeps strict CSP without mermaid script when unused', () => {
    const html = buildWebviewHtml({
      ...baseOptions(),
      assets: {
        css: 'body { content: "</style>"; }',
        js: 'const s = "</script><!--x";',
      },
    });

    expect(html).toContain(
      `content="default-src 'none'; img-src vscode-webview://source https: data:; style-src vscode-webview://source 'nonce-abc123nonce'; style-src-attr 'unsafe-inline'; script-src 'nonce-abc123nonce';"`,
    );
    expect(html).toContain('<style nonce="abc123nonce">body { content: "<\\/style>"; }</style>');
    expect(html).toContain('<script nonce="abc123nonce">const s = "<\\/script><\\!--x";</script>');
    expect(html).not.toContain('data-md-mermaid-runtime="1"');
    expect(html).not.toContain('<link rel="stylesheet"');
    expect(html).toContain(
      '<main id="md-reader-root" data-mermaid-src="vscode-webview://ext/dist/mermaid.js" data-initial-line="5">',
    );
  });

  it('never injects mermaid script into head even when body contains mermaid blocks', () => {
    const html = buildWebviewHtml({
      ...baseOptions(),
      body: '<div class="md-mermaid" data-line="0"><code>graph TD; A-->B;</code></div>',
    });
    const headMatch = /<head>([\s\S]*?)<\/head>/.exec(html);
    expect(headMatch).not.toBeNull();
    const head = headMatch?.[1] ?? '';

    expect(head).not.toContain('mermaid.js');
    expect(head).not.toContain('data-md-mermaid-runtime');
    expect(head).not.toContain('<script');
    expect(html).toContain(
      '<main id="md-reader-root" data-mermaid-src="vscode-webview://ext/dist/mermaid.js" data-initial-line="5">',
    );
  });

  it('falls back to external stylesheet and script tags when cached assets are missing', () => {
    const html = buildWebviewHtml({
      ...baseOptions(),
      assets: { css: null, js: null },
    });

    expect(html).toContain('<link rel="stylesheet" href="vscode-webview://ext/dist/webview.css">');
    expect(html).toContain(
      '<script nonce="abc123nonce" src="vscode-webview://ext/dist/webview.js"></script>',
    );
  });
});

describe('package.json manifest contracts', () => {
  it('pre-activates on Markdown files while preserving existing activation events', () => {
    const pkg = readPackageJson();
    const activationEvents: unknown = pkg['activationEvents'];
    expect(Array.isArray(activationEvents)).toBe(true);
    expect(activationEvents).toContain('onLanguage:markdown');
    expect(activationEvents).toContain('onCustomEditor:mdReader.readingView');
    expect(activationEvents).toContain('onCommand:mdReader.toggleView');
    expect(activationEvents).toContain('onCommand:mdReader.openReadingView');
    expect(activationEvents).toContain('onCommand:mdReader.openSourceView');
  });

  it('contributes mdReader.reuseReadingTab defaulting to true', () => {
    const pkg = readPackageJson();
    const contributes = pkg['contributes'] as {
      configuration?: {
        properties?: Record<string, { type?: string; default?: unknown; description?: string }>;
      };
    };
    const prop = contributes.configuration?.properties?.['mdReader.reuseReadingTab'];
    expect(prop?.type).toBe('boolean');
    expect(prop?.default).toBe(true);
    expect(typeof prop?.description).toBe('string');
  });

  it('keeps editor/title buttons mutually exclusive across custom and reusable reading views and hides query command', () => {
    const pkg = readPackageJson();
    const contributes = pkg['contributes'] as {
      commands?: { command?: string }[];
      menus?: { 'editor/title'?: { command?: string; group?: string; when?: string }[] };
    };
    const commandIds = (contributes.commands ?? []).map((item) => item.command);
    expect(commandIds).not.toContain('mdReader.getActiveDocumentUri');

    const titleMenus = contributes.menus?.['editor/title'] ?? [];
    const openReading = titleMenus.find((item) => item.command === 'mdReader.openReadingView');
    const openSource = titleMenus.find((item) => item.command === 'mdReader.openSourceView');

    expect(openReading?.group).toBe('navigation@-1');
    expect(openReading?.when).toContain('resourceLangId == markdown');
    expect(openReading?.when).toContain("activeCustomEditorId != 'mdReader.readingView'");
    expect(openReading?.when).toContain("activeWebviewPanelId != 'mdReader.reusableReadingView'");

    expect(openSource?.group).toBe('navigation@-1');
    expect(openSource?.when).toContain("activeCustomEditorId == 'mdReader.readingView'");
    expect(openSource?.when).toContain("activeWebviewPanelId == 'mdReader.reusableReadingView'");
  });
});

describe('loadWebviewAssets', () => {
  it('loads available assets and returns null per missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-reader-assets-'));
    try {
      expect(loadWebviewAssets(dir)).toEqual({ css: null, js: null });

      writeFileSync(join(dir, 'webview.css'), 'body{}', 'utf8');
      expect(loadWebviewAssets(dir)).toEqual({ css: 'body{}', js: null });

      writeFileSync(join(dir, 'webview.js'), 'void 0;', 'utf8');
      expect(loadWebviewAssets(dir)).toEqual({ css: 'body{}', js: 'void 0;' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
