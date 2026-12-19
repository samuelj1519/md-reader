import hljs from 'highlight.js/lib/common';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { createHeadingSlugger, type HeadingSlugger } from '../domain/links.ts';
import type { ImageDimensions } from './anchor-store.ts';

/** Result of mapping a Markdown image src to a webview-loadable URL and cache key. */
export interface ResolvedImage {
  readonly src: string;
  readonly cacheKey: string;
}

/** Optional hooks supplied by the host while rendering Markdown. */
export interface RenderMarkdownOptions {
  readonly resolveImage?: (rawSrc: string) => ResolvedImage | null;
  readonly getImageDimensions?: (cacheKey: string) => ImageDimensions | undefined;
}

/** Rendered HTML along with metadata used by the host for conditional asset loading. */
export interface RenderedMarkdown {
  readonly html: string;
  readonly hasMermaid: boolean;
}

interface RenderContext {
  readonly slugger: HeadingSlugger;
  readonly options: RenderMarkdownOptions;
  hasMermaid: boolean;
}

const TASK_MARKER_PATTERN = /^\[([ xX])\](?:[ \t]+|$)/;
const renderContexts = new WeakMap<object, RenderContext>();

function getRenderContext(env: unknown): RenderContext | undefined {
  if (typeof env === 'object' && env !== null) {
    return renderContexts.get(env);
  }
  return undefined;
}

function addClass(token: Token, className: string): void {
  const existing = token.attrGet('class');
  if (existing === null || existing.length === 0) {
    token.attrSet('class', className);
    return;
  }
  if (!existing.split(/\s+/).includes(className)) {
    token.attrSet('class', `${existing} ${className}`);
  }
}

function applyLineAttributes(token: Token, map: readonly [number, number] | null): void {
  if (map === null) {
    return;
  }
  const [startLine, endLine] = map;
  token.attrSet('data-line', String(startLine));
  if (endLine > startLine + 1) {
    token.attrSet('data-line-end', String(endLine));
  }
}

function formatLineAttributes(map: readonly [number, number] | null): string {
  if (map === null) {
    return '';
  }
  const [startLine, endLine] = map;
  const startAttr = ` data-line="${String(startLine)}"`;
  return endLine > startLine + 1 ? `${startAttr} data-line-end="${String(endLine)}"` : startAttr;
}

function extractInlineText(inlineToken: Token | undefined): string {
  if (inlineToken?.children === null || inlineToken?.children === undefined) {
    return '';
  }
  let text = '';
  for (const child of inlineToken.children) {
    if (child.type === 'text' || child.type === 'code_inline') {
      text += child.content;
    }
  }
  return text;
}

function getTaskInlineChildren(tokens: readonly Token[], itemIndex: number): Token[] | undefined {
  const paragraphToken = tokens[itemIndex + 1];
  const inlineToken = tokens[itemIndex + 2];
  if (
    paragraphToken?.type !== 'paragraph_open' ||
    inlineToken?.type !== 'inline' ||
    inlineToken.children === null
  ) {
    return undefined;
  }
  return inlineToken.children;
}

function tryConvertTaskItem(
  tokens: readonly Token[],
  itemIndex: number,
  TokenConstructor: new (type: string, tag: string, nesting: 0 | 1 | -1) => Token,
): void {
  const itemToken = tokens[itemIndex];
  const children = getTaskInlineChildren(tokens, itemIndex);
  const firstChild = children?.[0];
  if (itemToken === undefined || children === undefined || firstChild?.type !== 'text') {
    return;
  }

  const match = TASK_MARKER_PATTERN.exec(firstChild.content);
  if (match === null) {
    return;
  }

  firstChild.content = firstChild.content.slice(match[0].length);
  const checkboxToken = new TokenConstructor('task_list_checkbox', 'input', 0);
  checkboxToken.meta = { checked: match[1] === 'x' || match[1] === 'X' };
  children.unshift(checkboxToken);

  addClass(itemToken, 'md-task-list-item');
}

function mapListItemLine(tokens: readonly Token[], index: number, token: Token): void {
  const next = tokens[index + 1];
  const map =
    next?.type === 'paragraph_open' && next.hidden && next.map !== null ? next.map : token.map;
  applyLineAttributes(token, map);
}

function shouldInjectLineAttributes(token: Token): boolean {
  switch (token.type) {
    case 'paragraph_open':
      return !token.hidden;
    case 'heading_open':
    case 'table_open':
    case 'hr':
      return true;
    default:
      return false;
  }
}

function applyImageAttributes(
  token: Token,
  resolved: ResolvedImage,
  context: RenderContext | undefined,
): void {
  token.attrSet('src', resolved.src);
  token.attrSet('data-image-key', resolved.cacheKey);
  const dimensions = context?.options.getImageDimensions?.(resolved.cacheKey);
  if (dimensions !== undefined && dimensions.width > 0 && dimensions.height > 0) {
    token.attrSet('width', String(dimensions.width));
    token.attrSet('height', String(dimensions.height));
  }
  token.attrSet('loading', 'lazy');
  token.attrSet('decoding', 'async');
}

function highlightCode(
  md: MarkdownIt,
  content: string,
  lang: string,
): { readonly html: string; readonly highlighted: boolean } {
  const normalized = lang.trim().toLowerCase();
  if (normalized.length > 0 && hljs.getLanguage(normalized) !== undefined) {
    try {
      return {
        html: hljs.highlight(content, { language: normalized, ignoreIllegals: true }).value,
        highlighted: true,
      };
    } catch {
      // Fall back to escaped plain text if highlighting fails.
    }
  }
  return { html: md.utils.escapeHtml(content), highlighted: false };
}

function formatCodeClass(escapedLang: string, highlighted: boolean): string {
  if (escapedLang.length === 0) {
    return '';
  }
  return highlighted ? ` class="hljs language-${escapedLang}"` : ` class="language-${escapedLang}"`;
}

function renderMermaidBlockHtml(
  md: MarkdownIt,
  content: string,
  map: readonly [number, number] | null,
): string {
  const lineAttrs = formatLineAttributes(map);
  const escaped = md.utils.escapeHtml(content);
  return `<div class="md-mermaid"${lineAttrs}><pre class="md-mermaid-source"><code>${escaped}</code></pre></div>\n`;
}

function renderCodeBlockHtml(
  md: MarkdownIt,
  content: string,
  lang: string,
  map: readonly [number, number] | null,
): string {
  const trimmedLang = lang.trim();
  const { html: codeHtml, highlighted } = highlightCode(md, content, trimmedLang);
  const escapedLang = trimmedLang.length > 0 ? md.utils.escapeHtml(trimmedLang) : '';
  const langClass = formatCodeClass(escapedLang, highlighted);
  const langLabel =
    escapedLang.length > 0
      ? `<span class="md-code-lang">${escapedLang}</span>`
      : '<span class="md-code-lang"></span>';
  const lineAttrs = formatLineAttributes(map);
  return `<div class="md-code-block"${lineAttrs}><div class="md-code-header">${langLabel}<button type="button" class="md-copy-button" aria-label="Copy code">Copy</button></div><pre><code${langClass}>${codeHtml}</code></pre></div>\n`;
}

function createMarkdownRenderer(): MarkdownIt {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });

  md.core.ruler.after('inline', 'md_reader_headings_and_tasks', (state) => {
    const context = getRenderContext(state.env);
    const { tokens } = state;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined) {
        continue;
      }
      if (token.type === 'heading_open' && context !== undefined) {
        token.attrSet('id', context.slugger.next(extractInlineText(tokens[i + 1])));
      } else if (token.type === 'list_item_open') {
        tryConvertTaskItem(tokens, i, state.Token);
      }
    }
  });

  md.core.ruler.after('md_reader_headings_and_tasks', 'md_reader_source_lines', (state) => {
    const { tokens } = state;
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined) {
        continue;
      }
      if (token.type === 'list_item_open') {
        mapListItemLine(tokens, i, token);
      } else if (shouldInjectLineAttributes(token)) {
        applyLineAttributes(token, token.map);
      }
    }
  });

  md.renderer.rules['task_list_checkbox'] = (tokens, idx): string => {
    const meta: unknown = tokens[idx]?.meta;
    const checked =
      typeof meta === 'object' && meta !== null && Reflect.get(meta, 'checked') === true;
    const checkedAttr = checked ? ' checked' : '';
    return `<input class="md-task-checkbox" type="checkbox"${checkedAttr} disabled aria-disabled="true" tabindex="-1">`;
  };

  md.renderer.rules['fence'] = (tokens, idx, _options, env): string => {
    const token = tokens[idx];
    if (token === undefined) {
      return '';
    }
    const lang = token.info.trim().split(/\s+/)[0] ?? '';
    if (lang.toLowerCase() === 'mermaid') {
      const context = getRenderContext(env);
      if (context !== undefined) {
        context.hasMermaid = true;
      }
      return renderMermaidBlockHtml(md, token.content, token.map);
    }
    return renderCodeBlockHtml(md, token.content, lang, token.map);
  };

  md.renderer.rules['code_block'] = (tokens, idx): string => {
    const token = tokens[idx];
    if (token === undefined) {
      return '';
    }
    return renderCodeBlockHtml(md, token.content, '', token.map);
  };

  md.renderer.rules['image'] = (tokens, idx, options, env, self): string => {
    const token = tokens[idx];
    if (token === undefined) {
      return '';
    }
    const context = getRenderContext(env);
    const altText =
      token.children === null ? '' : self.renderInlineAsText(token.children, options, env);
    if (context?.options.resolveImage !== undefined) {
      const resolved = context.options.resolveImage(token.attrGet('src') ?? '');
      if (resolved === null) {
        const label = altText.length > 0 ? altText : 'Image unavailable';
        return `<span class="md-image-fallback">${md.utils.escapeHtml(label)}</span>`;
      }
      applyImageAttributes(token, resolved, context);
    } else {
      token.attrSet('loading', 'lazy');
      token.attrSet('decoding', 'async');
    }
    token.attrSet('alt', altText);
    return self.renderToken(tokens, idx, options);
  };

  return md;
}

const markdown = createMarkdownRenderer();

/** Renders Markdown source to sanitized HTML along with Mermaid presence metadata. */
export function renderMarkdownDocument(
  source: string,
  options: RenderMarkdownOptions = {},
): RenderedMarkdown {
  const env = {};
  const context: RenderContext = { slugger: createHeadingSlugger(), options, hasMermaid: false };
  renderContexts.set(env, context);
  const html = markdown.render(source, env);
  return { html, hasMermaid: context.hasMermaid };
}

/** Renders Markdown source to sanitized HTML with source-line mapping and read-only task lists. */
export function renderMarkdown(source: string, options: RenderMarkdownOptions = {}): string {
  return renderMarkdownDocument(source, options).html;
}
