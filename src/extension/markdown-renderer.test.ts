import { describe, expect, it } from 'vitest';
import { renderMarkdown, renderMarkdownDocument } from './markdown-renderer.ts';

describe('renderMarkdown', () => {
  it('injects heading ids (deduplicated) and data-line / data-line-end attributes', () => {
    const md = [
      '# Title',
      '',
      'Line one',
      'Line two',
      '',
      '## Title',
      '',
      '```ts',
      'const a = 1;',
      '```',
    ].join('\n');

    const html = renderMarkdown(md);
    expect(html).toContain('<h1 id="title" data-line="0">Title</h1>');
    expect(html).toContain('<p data-line="2" data-line-end="4">Line one\nLine two</p>');
    expect(html).toContain('<h2 id="title-1" data-line="5">Title</h2>');
    expect(html).toContain('<div class="md-code-block" data-line="7" data-line-end="10">');
    expect(html).toContain('<span class="md-code-lang">ts</span>');
    expect(html).toContain('class="md-copy-button"');
  });

  it('renders GFM tables, strikethrough, autolinks, and escapes raw HTML', () => {
    const md = [
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      '~~gone~~ https://example.com <script>alert(1)</script>',
    ].join('\n');

    const html = renderMarkdown(md);
    expect(html).toContain('<table data-line="0" data-line-end="3">');
    expect(html).toContain('<s>gone</s>');
    expect(html).toContain('<a href="https://example.com">https://example.com</a>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('renders read-only task list checkboxes with inline formatting preserved', () => {
    const md = ['- [ ] todo item', '- [x] **done** item', '- [X] upper'].join('\n');

    const html = renderMarkdown(md);
    expect(html).not.toContain('md-task-list"');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li class="md-task-list-item" data-line="0">');
    expect(html).toContain(
      '<input class="md-task-checkbox" type="checkbox" disabled aria-disabled="true" tabindex="-1">todo item',
    );
    expect(html).toContain(
      '<input class="md-task-checkbox" type="checkbox" checked disabled aria-disabled="true" tabindex="-1"><strong>done</strong> item',
    );
    expect(html).toContain(
      '<input class="md-task-checkbox" type="checkbox" checked disabled aria-disabled="true" tabindex="-1">upper',
    );
  });

  it('keeps bullets on plain items in a mixed list', () => {
    const md = ['- plain item', '- [ ] task item', '- [x] done', '- another plain'].join('\n');
    const html = renderMarkdown(md);
    expect(html).not.toContain('class="md-task-list"');
    expect(html).toContain('<li data-line="0">plain item</li>');
    expect(html).toContain('<li class="md-task-list-item" data-line="1">');
    expect(html).toContain('<li class="md-task-list-item" data-line="2">');
    expect(html).toContain('<li data-line="3">another plain</li>');
  });

  it('highlights known languages synchronously and keeps raw escaped text', () => {
    const tsSource = 'const count = 42;';
    const jsonSource = '{"ok": true}';
    const md = [
      '```ts',
      tsSource,
      '```',
      '',
      '```JSON',
      jsonSource,
      '```',
      '',
      '```html',
      '<script>alert(1)</script>',
      '```',
    ].join('\n');

    const html = renderMarkdown(md);
    expect(html).toContain('<code class="hljs language-ts">');
    expect(html).toContain('<code class="hljs language-JSON">');
    expect(html).toContain('<code class="hljs language-html">');
    expect(html).toContain('<span class="hljs-keyword">const</span>');
    expect(html).toContain('<span class="hljs-number">42</span>');
    expect(html).toContain('<span class="hljs-attr">&quot;ok&quot;</span>');
    expect(html).toContain('<span class="md-code-lang">ts</span>');
    expect(html).toContain('class="md-copy-button"');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;');

    const tsCodeMatch = /<code class="hljs language-ts">([\s\S]*?)<\/code>/.exec(html);
    expect(tsCodeMatch?.[1]?.replaceAll(/<[^>]+>/g, '').trim()).toBe(tsSource);
  });

  it('escapes raw HTML in highlighted and unknown/unlabeled code blocks', () => {
    const md = [
      '```ts',
      'const x = "<script>alert(1)</script>";',
      '```',
      '',
      '```foobarlang',
      '<b>raw</b>',
      '```',
      '',
      '```',
      'plain <tag>',
      '```',
      '',
      '    const b = 2 < 3;',
    ].join('\n');
    const html = renderMarkdown(md);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<code class="language-foobarlang">&lt;b&gt;raw&lt;/b&gt;\n</code>');
    expect(html).toContain('<code>plain &lt;tag&gt;\n</code>');
    expect(html).toContain('<code>const b = 2 &lt; 3;\n</code>');
  });

  it('maps image src and injects cached dimensions when provided', () => {
    const html = renderMarkdown('![Diagram](./arch.png)', {
      resolveImage: (rawSrc) =>
        rawSrc === './arch.png'
          ? { src: 'vscode-webview://test/arch.png', cacheKey: 'file:///arch.png' }
          : null,
      getImageDimensions: (key) =>
        key === 'file:///arch.png' ? { width: 800, height: 450 } : undefined,
    });

    expect(html).toContain('src="vscode-webview://test/arch.png"');
    expect(html).toContain('data-image-key="file:///arch.png"');
    expect(html).toContain('width="800"');
    expect(html).toContain('height="450"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain('alt="Diagram"');

    const plainImgHtml = renderMarkdown('![Plain](https://example.com/p.png)');
    expect(plainImgHtml).toContain('loading="lazy"');
    expect(plainImgHtml).toContain('decoding="async"');
  });

  it('renders fallback text without src when an image is rejected or unresolved', () => {
    const html = renderMarkdown('![Blocked diagram](../../secret.png) ![](../../empty.png)', {
      resolveImage: () => null,
    });

    expect(html).not.toContain('<img');
    expect(html).not.toContain('secret.png');
    expect(html).not.toContain('empty.png');
    expect(html).toContain('<span class="md-image-fallback">Blocked diagram</span>');
    expect(html).toContain('<span class="md-image-fallback">Image unavailable</span>');
  });
});

describe('renderMarkdownDocument Mermaid detection', () => {
  it('returns hasMermaid: false for ordinary documents, non-mermaid fences, and inline code', () => {
    const md = [
      '# Doc',
      '',
      'Inline `mermaid` mention.',
      '',
      '```ts',
      'const diagram = "mermaid";',
      '```',
      '',
      '    mermaid',
    ].join('\n');

    const result = renderMarkdownDocument(md);
    expect(result.hasMermaid).toBe(false);
    expect(result.html).not.toContain('class="md-mermaid"');
  });

  it('detects mermaid fences case-insensitively and preserves escaped source and line spans', () => {
    const md = [
      '```mermaid',
      'flowchart TD',
      '  A["<script>alert(1)</script>"] --> B',
      '```',
      '',
      '```MERMAID',
      'sequenceDiagram',
      '  Alice->>Bob: Hi',
      '```',
      '',
      '```Mermaid',
      'pie title Pets',
      '  "Dogs" : 10',
      '```',
    ].join('\n');

    const result = renderMarkdownDocument(md);
    expect(result.hasMermaid).toBe(true);
    expect(result.html).toContain('<div class="md-mermaid" data-line="0" data-line-end="4">');
    expect(result.html).toContain('<div class="md-mermaid" data-line="5" data-line-end="9">');
    expect(result.html).toContain('<div class="md-mermaid" data-line="10" data-line-end="14">');
    expect(result.html).toContain('<pre class="md-mermaid-source"><code>');
    expect(result.html).not.toContain('<script>');
    expect(result.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
