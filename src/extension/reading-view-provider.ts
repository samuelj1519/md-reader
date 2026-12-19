import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ScrollTarget } from '../domain/anchor.ts';
import { classifyLink } from '../domain/links.ts';
import {
  parseWebviewToHostMessage,
  type HostToWebviewMessage,
  type WebviewToHostMessage,
} from '../domain/messages.ts';
import type { AnchorStore } from './anchor-store.ts';
import { renderMarkdown, type ResolvedImage } from './markdown-renderer.ts';
import { resolveRelativePathWithinRoots } from './path-boundary.ts';

export const READING_VIEW_TYPE = 'mdReader.readingView';
const DEFAULT_FLUSH_TIMEOUT_MS = 120;
const EMPTY_HINT =
  'This document is empty. Click the code icon in the top right to return to editing.';

interface PendingFlush {
  readonly resolve: (target: ScrollTarget | undefined) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface PanelEntry {
  readonly panel: vscode.WebviewPanel;
  readonly flushAnchor: (timeoutMs: number) => Promise<ScrollTarget | undefined>;
}

/** Host callbacks wired by activate() to keep provider decoupled from ViewSwitcher. */
export interface ReadingViewActions {
  readonly onRequestSourceSwitch: (
    uri: vscode.Uri,
    forceCursorLine: number | null,
  ) => Promise<void>;
  readonly onOpenMarkdownLink: (targetUri: vscode.Uri, headingId: string | null) => Promise<void>;
}

const CHANGE_DEBOUNCE_MS = 80;
const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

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

function getAllowedRoots(documentUri: vscode.Uri): readonly vscode.Uri[] {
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

function resolveRelativeUri(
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

function createImageResolver(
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
    const imageUri = resolveRelativeUri(documentUri, trimmed, allowedRoots);
    if (imageUri === null) {
      return null;
    }
    return {
      src: webview.asWebviewUri(imageUri).toString(),
      cacheKey: imageUri.toString(),
    };
  };
}

function initialAttributes(target: ScrollTarget | null, headingId: string | null): string {
  const attrs: string[] = [];
  if (target !== null) {
    attrs.push(`data-initial-line="${String(target.anchor.line)}"`);
    attrs.push(`data-initial-ratio="${String(target.anchor.ratio)}"`);
    attrs.push(`data-initial-alignment="${target.alignment}"`);
  }
  if (headingId !== null) {
    attrs.push(`data-initial-heading="${escapeHtml(headingId)}"`);
  }
  return attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
}

function createNonce(): string {
  return randomBytes(24).toString('base64url');
}

/** Custom text editor provider rendering Markdown in a read-only webview. */
export class ReadingViewProvider implements vscode.CustomTextEditorProvider {
  readonly #extensionUri: vscode.Uri;
  readonly #anchorStore: AnchorStore;
  readonly #panels = new Map<string, PanelEntry>();
  #actions: ReadingViewActions | undefined;

  constructor(extensionUri: vscode.Uri, anchorStore: AnchorStore) {
    this.#extensionUri = extensionUri;
    this.#anchorStore = anchorStore;
  }

  setActions(actions: ReadingViewActions): void {
    this.#actions = actions;
  }

  async requestAnchorFlush(
    uri: vscode.Uri,
    timeoutMs: number = DEFAULT_FLUSH_TIMEOUT_MS,
  ): Promise<ScrollTarget | undefined> {
    const entry = this.#panels.get(uri.toString());
    if (entry === undefined) {
      return undefined;
    }
    return entry.flushAnchor(timeoutMs);
  }

  focusAndScrollIfOpen(uri: vscode.Uri, headingId: string | null): boolean {
    const entry = this.#panels.get(uri.toString());
    if (entry === undefined) {
      return false;
    }
    entry.panel.reveal();
    if (headingId !== null) {
      const message: HostToWebviewMessage = { type: 'scrollTo', target: null, headingId };
      void entry.panel.webview.postMessage(message);
    }
    return true;
  }

  resolveCustomTextEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel): void {
    const { webview } = webviewPanel;
    const uriKey = document.uri.toString();
    const allowedRoots = getAllowedRoots(document.uri);
    const localResourceRoots = [vscode.Uri.joinPath(this.#extensionUri, 'dist'), ...allowedRoots];
    webview.options = { enableScripts: true, localResourceRoots };

    const resolveImage = createImageResolver(document.uri, webview, allowedRoots);
    const renderBody = (): { html: string; isEmpty: boolean } => {
      const text = document.getText();
      if (text.trim().length === 0) {
        return { html: buildEmptyStateHtml(EMPTY_HINT), isEmpty: true };
      }
      const html = renderMarkdown(text, {
        resolveImage,
        getImageDimensions: (key) => this.#anchorStore.getImageDimensions(key),
      });
      return { html, isEmpty: false };
    };

    const pendingHeading = this.#anchorStore.consumePendingHeading(uriKey) ?? null;
    const initialTarget =
      pendingHeading === null ? (this.#anchorStore.getTarget(uriKey) ?? null) : null;
    const initial = renderBody();
    webview.html = this.#html(webview, initial.html, initialTarget, pendingHeading);

    let isReady = false;
    let needsRenderOnReady = false;
    let flushCounter = 0;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const pendingFlushes = new Map<string, PendingFlush>();

    const resolveFlush = (requestId: string, target: ScrollTarget | undefined): void => {
      const pending = pendingFlushes.get(requestId);
      if (pending === undefined) {
        return;
      }
      pendingFlushes.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve(target);
    };

    const flushAnchor = (timeoutMs: number): Promise<ScrollTarget | undefined> => {
      if (!isReady) {
        return Promise.resolve(undefined);
      }
      flushCounter += 1;
      const requestId = `flush-${String(flushCounter)}`;
      return new Promise<ScrollTarget | undefined>((resolve) => {
        const timer = setTimeout(() => {
          resolveFlush(requestId, undefined);
        }, timeoutMs);
        pendingFlushes.set(requestId, { resolve, timer });
        const message: HostToWebviewMessage = { type: 'flushAnchor', requestId };
        void webview.postMessage(message).then((sent) => {
          if (!sent) {
            resolveFlush(requestId, undefined);
          }
        });
      });
    };

    const entry: PanelEntry = { panel: webviewPanel, flushAnchor };
    this.#panels.set(uriKey, entry);

    const sendRender = (): void => {
      const rendered = renderBody();
      const message: HostToWebviewMessage = {
        type: 'render',
        html: rendered.html,
        isEmpty: rendered.isEmpty,
        emptyHint: EMPTY_HINT,
        target: null,
        headingId: null,
        preserveScroll: true,
      };
      void webview.postMessage(message);
    };

    const messageSubscription = webview.onDidReceiveMessage((raw: unknown) => {
      const message = parseWebviewToHostMessage(raw);
      if (message === undefined) {
        return;
      }
      if (message.type === 'ready') {
        isReady = true;
        if (needsRenderOnReady) {
          needsRenderOnReady = false;
          sendRender();
        }
        return;
      }
      if (message.type === 'anchorFlushed') {
        this.#anchorStore.setTarget(uriKey, message.target);
        resolveFlush(message.requestId, message.target);
        return;
      }
      this.#handleMessage(document.uri, uriKey, allowedRoots, message);
    });

    const changeSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() !== uriKey) {
        return;
      }
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        if (!isReady) {
          needsRenderOnReady = true;
          return;
        }
        sendRender();
      }, CHANGE_DEBOUNCE_MS);
    });

    webviewPanel.onDidDispose(() => {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }
      for (const pending of pendingFlushes.values()) {
        clearTimeout(pending.timer);
        pending.resolve(undefined);
      }
      pendingFlushes.clear();
      messageSubscription.dispose();
      changeSubscription.dispose();
      if (this.#panels.get(uriKey) === entry) {
        this.#panels.delete(uriKey);
      }
    });
  }

  #handleMessage(
    documentUri: vscode.Uri,
    uriKey: string,
    allowedRoots: readonly vscode.Uri[],
    message: WebviewToHostMessage,
  ): void {
    switch (message.type) {
      case 'ready':
      case 'anchorFlushed':
        return;
      case 'anchorChanged':
        this.#anchorStore.setTarget(uriKey, message.target);
        return;
      case 'doubleClickBlock':
        this.#anchorStore.setTarget(uriKey, message.target);
        void this.#actions?.onRequestSourceSwitch(documentUri, message.line);
        return;
      case 'openLink':
        this.#handleOpenLink(documentUri, allowedRoots, message.href);
        return;
      case 'imageSize':
        this.#anchorStore.setImageDimensions(message.key, {
          width: message.width,
          height: message.height,
        });
        return;
      case 'copyCode':
        void vscode.env.clipboard.writeText(message.text);
        return;
    }
  }

  #handleOpenLink(
    documentUri: vscode.Uri,
    allowedRoots: readonly vscode.Uri[],
    rawHref: string,
  ): void {
    const classified = classifyLink(rawHref);
    switch (classified.kind) {
      case 'external':
        void vscode.env.openExternal(vscode.Uri.parse(classified.href));
        return;
      case 'markdown': {
        const targetUri = resolveRelativeUri(documentUri, classified.path, allowedRoots);
        if (targetUri !== null) {
          void this.#actions?.onOpenMarkdownLink(targetUri, classified.fragment);
        }
        return;
      }
      case 'otherLocal': {
        const targetUri = resolveRelativeUri(documentUri, classified.path, allowedRoots);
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

  #html(
    webview: vscode.Webview,
    body: string,
    target: ScrollTarget | null,
    headingId: string | null,
  ): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.#extensionUri, 'dist', 'webview.js'),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.#extensionUri, 'dist', 'webview.css'),
    );
    const nonce = createNonce();
    const attrs = initialAttributes(target, headingId);
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri.toString()}">
  <title>MD Reader</title>
</head>
<body>
  <main id="md-reader-root"${attrs}>${body}</main>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}
