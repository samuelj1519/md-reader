import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ScrollTarget } from '../domain/anchor.ts';
import { classifyLink } from '../domain/links.ts';
import type { HostToWebviewMessage } from '../domain/messages.ts';
import type { AnchorStore } from './anchor-store.ts';
import { renderMarkdownDocument, type ResolvedImage } from './markdown-renderer.ts';
import { resolveRelativePathWithinRoots } from './path-boundary.ts';
import { RenderCache, type CachedRenderBody, type RenderCacheKey } from './render-cache.ts';
import { buildWebviewHtml, loadWebviewAssets, type CachedWebviewAssets } from './webview-html.ts';

export const EMPTY_HINT =
  'This document is empty. Click the code icon in the top right to return to editing.';
export const DEFAULT_FLUSH_TIMEOUT_MS = 120;
export const CHANGE_DEBOUNCE_MS = 80;

const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

interface PendingFlush {
  readonly generation: number;
  readonly documentUri: string;
  readonly resolve: (target: ScrollTarget | undefined) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildEmptyStateHtml(emptyHint: string): string {
  return `<section class="md-empty-state"><p>${escapeHtml(emptyHint)}</p></section>`;
}

function initialAttributes(
  target: ScrollTarget | null,
  headingId: string | null,
  generation: number,
  documentUri: string,
): string {
  const attrs: string[] = [
    `data-generation="${String(generation)}"`,
    `data-document-uri="${escapeHtml(documentUri)}"`,
  ];
  if (target !== null) {
    attrs.push(`data-initial-line="${String(target.anchor.line)}"`);
    attrs.push(`data-initial-ratio="${String(target.anchor.ratio)}"`);
    attrs.push(`data-initial-alignment="${target.alignment}"`);
  }
  if (headingId !== null) {
    attrs.push(`data-initial-heading="${escapeHtml(headingId)}"`);
  }
  return ` ${attrs.join(' ')}`;
}

function createNonce(): string {
  return randomBytes(24).toString('base64url');
}

/** Coordinates request/response anchor flushes for a single webview instance. */
export class AnchorFlushController {
  #flushCounter = 0;
  readonly #pendingFlushes = new Map<string, PendingFlush>();

  flush(
    webview: vscode.Webview,
    isReady: boolean,
    generation: number,
    documentUri: string,
    timeoutMs: number = DEFAULT_FLUSH_TIMEOUT_MS,
  ): Promise<ScrollTarget | undefined> {
    if (!isReady) {
      return Promise.resolve(undefined);
    }
    this.#flushCounter += 1;
    const requestId = `flush-${String(generation)}-${String(this.#flushCounter)}`;
    return new Promise<ScrollTarget | undefined>((resolve) => {
      const timer = setTimeout(() => {
        this.#cancelOne(requestId);
      }, timeoutMs);
      this.#pendingFlushes.set(requestId, { generation, documentUri, resolve, timer });
      const message: HostToWebviewMessage = { type: 'flushAnchor', requestId, generation };
      try {
        void Promise.resolve(webview.postMessage(message)).then(
          (sent) => {
            if (!sent) {
              this.#cancelOne(requestId);
            }
          },
          () => {
            this.#cancelOne(requestId);
          },
        );
      } catch {
        this.#cancelOne(requestId);
      }
    });
  }

  #cancelOne(requestId: string): void {
    const pending = this.#pendingFlushes.get(requestId);
    if (pending === undefined) {
      return;
    }
    this.#pendingFlushes.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(undefined);
  }

  resolve(
    requestId: string,
    generation: number,
    documentUri: string,
    target: ScrollTarget,
  ): boolean {
    const pending = this.#pendingFlushes.get(requestId);
    if (
      pending === undefined ||
      pending.generation !== generation ||
      pending.documentUri !== documentUri
    ) {
      return false;
    }
    this.#pendingFlushes.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(target);
    return true;
  }

  cancelAll(): void {
    for (const pending of this.#pendingFlushes.values()) {
      clearTimeout(pending.timer);
      pending.resolve(undefined);
    }
    this.#pendingFlushes.clear();
  }
}

/** Shared rendering, asset caching, path boundary, and link handling for both reading view modes. */
export class ReadingRenderHost {
  readonly #extensionUri: vscode.Uri;
  readonly #anchorStore: AnchorStore;
  readonly #cachedAssets: CachedWebviewAssets;
  readonly #renderCache = new RenderCache();

  constructor(extensionUri: vscode.Uri, anchorStore: AnchorStore) {
    this.#extensionUri = extensionUri;
    this.#anchorStore = anchorStore;
    this.#cachedAssets =
      extensionUri.scheme === 'file'
        ? loadWebviewAssets(vscode.Uri.joinPath(extensionUri, 'dist').fsPath)
        : { css: null, js: null };
  }

  getAllowedRoots(documentUri: vscode.Uri): readonly vscode.Uri[] {
    if (documentUri.scheme === 'untitled') {
      return [];
    }
    const docDir = vscode.Uri.joinPath(documentUri, '..');
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(documentUri);
    if (workspaceFolder !== undefined && workspaceFolder.uri.toString() !== docDir.toString()) {
      return [docDir, workspaceFolder.uri];
    }
    return [docDir];
  }

  getLocalResourceRoots(allowedRoots: readonly vscode.Uri[]): vscode.Uri[] {
    return [vscode.Uri.joinPath(this.#extensionUri, 'dist'), ...allowedRoots];
  }

  resolveRelativeUri(
    documentUri: vscode.Uri,
    rawRelativePath: string,
    allowedRoots: readonly vscode.Uri[],
  ): vscode.Uri | null {
    const resolvedPath = resolveRelativePathWithinRoots(documentUri, rawRelativePath, allowedRoots);
    if (resolvedPath === null) {
      return null;
    }
    return documentUri.with({ path: resolvedPath, query: '', fragment: '' });
  }

  #createImageResolver(
    documentUri: vscode.Uri,
    webview: vscode.Webview,
    allowedRoots: readonly vscode.Uri[],
  ): (rawSrc: string) => ResolvedImage | null {
    return (rawSrc: string): ResolvedImage | null => {
      const trimmed = rawSrc.trim();
      if (trimmed.length === 0) {
        return null;
      }
      if (/^https:/i.test(trimmed) || /^data:image\//i.test(trimmed)) {
        return { src: trimmed, cacheKey: trimmed };
      }
      if (SCHEME_PATTERN.test(trimmed) || trimmed.startsWith('//')) {
        return null;
      }
      const imageUri = this.resolveRelativeUri(documentUri, trimmed, allowedRoots);
      if (imageUri === null) {
        return null;
      }
      return {
        src: webview.asWebviewUri(imageUri).toString(),
        cacheKey: imageUri.toString(),
      };
    };
  }

  renderBody(
    document: vscode.TextDocument,
    webview: vscode.Webview,
    allowedRoots: readonly vscode.Uri[],
  ): CachedRenderBody {
    const uriKey = document.uri.toString();
    const allowedRootsKey = allowedRoots.map((root) => root.toString()).join('\u0000');
    const webviewUriSignature = `${webview.cspSource}\u0000${webview.asWebviewUri(document.uri).toString()}`;
    const cacheKey: RenderCacheKey = {
      uriKey,
      version: document.version,
      imageDimensionsVersion: this.#anchorStore.imageDimensionsVersion,
      allowedRootsKey,
      webviewUriSignature,
    };
    const cached = this.#renderCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const text = document.getText();
    const resolveImage = this.#createImageResolver(document.uri, webview, allowedRoots);
    const result: CachedRenderBody =
      text.trim().length === 0
        ? { html: buildEmptyStateHtml(EMPTY_HINT), isEmpty: true, hasMermaid: false }
        : (() => {
            const rendered = renderMarkdownDocument(text, {
              resolveImage,
              getImageDimensions: (key) => this.#anchorStore.getImageDimensions(key),
            });
            return { html: rendered.html, isEmpty: false, hasMermaid: rendered.hasMermaid };
          })();
    this.#renderCache.set(cacheKey, result);
    return result;
  }

  renderNoticeHtml(message: string): string {
    return buildEmptyStateHtml(message);
  }

  buildHtml(
    webview: vscode.Webview,
    body: string,
    target: ScrollTarget | null,
    headingId: string | null,
    generation: number,
    documentUri: string,
  ): string {
    const scriptUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.#extensionUri, 'dist', 'webview.js'))
      .toString();
    const styleUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.#extensionUri, 'dist', 'webview.css'))
      .toString();
    const mermaidUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.#extensionUri, 'dist', 'mermaid.js'))
      .toString();
    return buildWebviewHtml({
      cspSource: webview.cspSource,
      nonce: createNonce(),
      body,
      initialAttrs: initialAttributes(target, headingId, generation, documentUri),
      styleUri,
      scriptUri,
      mermaidUri,
      assets: this.#cachedAssets,
    });
  }

  invalidateDocumentCache(uri: vscode.Uri): void {
    this.#renderCache.invalidateUri(uri.toString());
  }

  clearRenderCache(): void {
    this.#renderCache.clear();
  }

  handleOpenLink(
    documentUri: vscode.Uri,
    allowedRoots: readonly vscode.Uri[],
    rawHref: string,
    onMarkdownLink: (targetUri: vscode.Uri, headingId: string | null) => Promise<void>,
  ): void {
    const classified = classifyLink(rawHref);
    switch (classified.kind) {
      case 'external':
        void vscode.env.openExternal(vscode.Uri.parse(classified.href));
        return;
      case 'markdown': {
        const targetUri = this.resolveRelativeUri(documentUri, classified.path, allowedRoots);
        if (targetUri !== null) {
          void onMarkdownLink(targetUri, classified.fragment);
        }
        return;
      }
      case 'otherLocal': {
        const targetUri = this.resolveRelativeUri(documentUri, classified.path, allowedRoots);
        if (targetUri !== null) {
          void vscode.commands.executeCommand('vscode.open', targetUri);
        }
        return;
      }
      case 'fragment':
      case 'ignored':
        return;
    }
  }
}
