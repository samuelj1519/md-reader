import * as vscode from 'vscode';
import type { ScrollTarget } from '../domain/anchor.ts';
import {
  parseWebviewToHostMessage,
  type HostToWebviewMessage,
  type WebviewToHostMessage,
} from '../domain/messages.ts';
import type { AnchorStore } from './anchor-store.ts';
import {
  AnchorFlushController,
  CHANGE_DEBOUNCE_MS,
  DEFAULT_FLUSH_TIMEOUT_MS,
  EMPTY_HINT,
  type ReadingRenderHost,
} from './reading-render-host.ts';

export const READING_VIEW_TYPE = 'mdReader.readingView';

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

/** Custom text editor provider rendering Markdown in a read-only webview. */
export class ReadingViewProvider implements vscode.CustomTextEditorProvider {
  readonly #anchorStore: AnchorStore;
  readonly #renderHost: ReadingRenderHost;
  readonly #panels = new Map<string, PanelEntry>();
  #actions: ReadingViewActions | undefined;

  constructor(anchorStore: AnchorStore, renderHost: ReadingRenderHost) {
    this.#anchorStore = anchorStore;
    this.#renderHost = renderHost;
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
    const allowedRoots = this.#renderHost.getAllowedRoots(document.uri);
    webview.options = {
      enableScripts: true,
      localResourceRoots: this.#renderHost.getLocalResourceRoots(allowedRoots),
    };

    const pendingHeading = this.#anchorStore.consumePendingHeading(uriKey) ?? null;
    const initialTarget =
      pendingHeading === null ? (this.#anchorStore.getTarget(uriKey) ?? null) : null;
    let nextGeneration = 1;
    let generation = 1;
    let confirmedGeneration = 0;
    let isReady = false;
    let needsRender = false;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const initial = this.#renderHost.renderBody(document, webview, allowedRoots);
    webview.html = this.#renderHost.buildHtml(
      webview,
      initial.html,
      initialTarget,
      pendingHeading,
      generation,
      uriKey,
    );

    const flusher = new AnchorFlushController();

    const entry: PanelEntry = {
      panel: webviewPanel,
      flushAnchor: (timeoutMs) =>
        flusher.flush(
          webview,
          isReady && confirmedGeneration === generation,
          generation,
          uriKey,
          timeoutMs,
        ),
    };
    this.#panels.set(uriKey, entry);

    const sendRender = async (): Promise<void> => {
      if (disposed) {
        return;
      }
      nextGeneration += 1;
      const targetGeneration = nextGeneration;
      generation = targetGeneration;
      const rendered = this.#renderHost.renderBody(document, webview, allowedRoots);
      const message: HostToWebviewMessage = {
        type: 'render',
        generation: targetGeneration,
        documentUri: uriKey,
        html: rendered.html,
        isEmpty: rendered.isEmpty,
        emptyHint: EMPTY_HINT,
        target: null,
        headingId: null,
        preserveScroll: true,
      };
      let sent = false;
      try {
        sent = await webview.postMessage(message);
      } catch {
        sent = false;
      }
      if (!sent && !disposed && generation === targetGeneration) {
        if (confirmedGeneration > 0) {
          generation = confirmedGeneration;
        }
        needsRender = true;
      }
    };

    const confirmIfCurrent = (msgGeneration: number, msgUri: string): void => {
      if (msgGeneration === generation && msgUri === uriKey) {
        confirmedGeneration = msgGeneration;
      }
    };

    const handleIncomingMessage = (message: WebviewToHostMessage): void => {
      if (message.type === 'ready') {
        isReady = true;
        confirmIfCurrent(message.generation, message.documentUri);
        if (needsRender) {
          needsRender = false;
          void sendRender();
        }
        return;
      }
      if (message.type === 'renderAck') {
        confirmIfCurrent(message.generation, message.documentUri);
        return;
      }
      if (message.generation !== generation || message.documentUri !== uriKey) {
        return;
      }
      if (message.type === 'anchorFlushed') {
        const resolved = flusher.resolve(
          message.requestId,
          message.generation,
          message.documentUri,
          message.target,
        );
        if (resolved) {
          this.#anchorStore.setTarget(uriKey, message.target);
        }
        return;
      }
      this.#handleMessage(document.uri, uriKey, allowedRoots, message);
    };

    const messageSubscription = webview.onDidReceiveMessage((raw: unknown) => {
      const message = parseWebviewToHostMessage(raw);
      if (message !== undefined) {
        handleIncomingMessage(message);
      }
    });

    const viewStateSubscription = webviewPanel.onDidChangeViewState((event) => {
      if (
        (event.webviewPanel.visible || event.webviewPanel.active) &&
        isReady &&
        (needsRender || confirmedGeneration !== generation)
      ) {
        needsRender = false;
        void sendRender();
      }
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
          needsRender = true;
          return;
        }
        void sendRender();
      }, CHANGE_DEBOUNCE_MS);
    });

    webviewPanel.onDidDispose(() => {
      disposed = true;
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
      }
      flusher.cancelAll();
      messageSubscription.dispose();
      viewStateSubscription.dispose();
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
      case 'renderAck':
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
        this.#renderHost.handleOpenLink(
          documentUri,
          allowedRoots,
          message.href,
          (targetUri, headingId) =>
            this.#actions?.onOpenMarkdownLink(targetUri, headingId) ?? Promise.resolve(),
        );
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
}
