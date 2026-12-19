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

export const REUSABLE_READING_VIEW_TYPE = 'mdReader.reusableReadingView';
export const REUSABLE_ACTIVE_CONTEXT_KEY = 'mdReader.reusableReadingViewActive';
export const DEFAULT_RENDER_ACK_TIMEOUT_MS = 1000;

/** Currently focused reusable reading view tab and its confirmed bound document. */
export interface ActiveReusableSession {
  readonly uri: vscode.Uri;
  readonly viewColumn: vscode.ViewColumn;
}

/** Host callbacks wired by activate() to keep ReusableReadingPanelManager decoupled from ViewSwitcher. */
export interface ReusableReadingPanelActions {
  readonly onRequestSourceSwitch: (
    uri: vscode.Uri,
    forceCursorLine: number | null,
  ) => Promise<void>;
}

interface PendingRenderState {
  readonly target: ScrollTarget | null;
  readonly headingId: string | null;
  readonly preserveScroll: boolean;
}

interface DocumentBinding {
  readonly document: vscode.TextDocument;
  readonly uriKey: string;
  readonly allowedRoots: readonly vscode.Uri[];
  readonly title: string;
  readonly generation: number;
  readonly version: number;
}

type PendingKind = 'switch' | 'update' | 'recover';

interface PendingTarget {
  binding: DocumentBinding;
  state: PendingRenderState;
  readonly kind: PendingKind;
  ackTimer: ReturnType<typeof setTimeout> | undefined;
  retryCount: number;
}

interface ReusablePanelEntry {
  readonly panel: vscode.WebviewPanel;
  readonly flusher: AnchorFlushController;
  readonly inFlightBindings: Map<number, DocumentBinding>;
  viewColumn: vscode.ViewColumn;
  confirmed: DocumentBinding;
  pending: PendingTarget | undefined;
  nextGeneration: number;
  isReady: boolean;
  deliveringGeneration: number | undefined;
  isRefreshing: boolean;
  missingFileNotified: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | undefined;
  readonly disposables: vscode.Disposable[];
}

function formatPanelTitle(document: vscode.TextDocument): string {
  const path = document.uri.path;
  const lastSlash = path.lastIndexOf('/');
  const baseName = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  return `MD Reader: ${baseName.length > 0 ? baseName : 'Untitled'}`;
}

function clearEntryTimer(entry: ReusablePanelEntry): void {
  if (entry.debounceTimer !== undefined) {
    clearTimeout(entry.debounceTimer);
    entry.debounceTimer = undefined;
  }
}

function clearAckTimer(target: PendingTarget | undefined): void {
  if (target?.ackTimer !== undefined) {
    clearTimeout(target.ackTimer);
    target.ackTimer = undefined;
  }
}

function dedupeUris(groups: readonly (readonly vscode.Uri[])[]): vscode.Uri[] {
  const seen = new Set<string>();
  const result: vscode.Uri[] = [];
  for (const group of groups) {
    for (const uri of group) {
      const key = uri.toString();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(uri);
      }
    }
  }
  return result;
}

function pruneInFlightUpTo(map: Map<number, DocumentBinding>, maxGeneration: number): void {
  for (const generation of map.keys()) {
    if (generation <= maxGeneration) {
      map.delete(generation);
    }
  }
}

function hasUnconfirmedInFlight(entry: ReusablePanelEntry): boolean {
  for (const binding of entry.inFlightBindings.values()) {
    if (
      binding.uriKey !== entry.confirmed.uriKey ||
      binding.generation !== entry.confirmed.generation
    ) {
      return true;
    }
  }
  return false;
}

function isRecovering(entry: ReusablePanelEntry): boolean {
  return entry.pending?.kind === 'recover';
}

/** Manages at most one retained reading WebviewPanel per editor column for fast toggling. */
export class ReusableReadingPanelManager implements vscode.Disposable {
  readonly #anchorStore: AnchorStore;
  readonly #renderHost: ReadingRenderHost;
  readonly #ackTimeoutMs: number;
  readonly #panelsByColumn = new Map<vscode.ViewColumn, ReusablePanelEntry>();
  readonly #entries = new Set<ReusablePanelEntry>();
  readonly #changeSubscription: vscode.Disposable;
  #actions: ReusableReadingPanelActions | undefined;
  #lastActiveContext = false;

  constructor(
    anchorStore: AnchorStore,
    renderHost: ReadingRenderHost,
    ackTimeoutMs: number = DEFAULT_RENDER_ACK_TIMEOUT_MS,
  ) {
    this.#anchorStore = anchorStore;
    this.#renderHost = renderHost;
    this.#ackTimeoutMs = ackTimeoutMs;
    this.#changeSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
      this.#handleDocumentChanged(event.document);
    });
  }

  setActions(actions: ReusableReadingPanelActions): void {
    this.#actions = actions;
  }

  getActiveSession(): ActiveReusableSession | undefined {
    for (const entry of this.#entries) {
      if (entry.panel.active && !isRecovering(entry)) {
        return {
          uri: entry.confirmed.document.uri,
          viewColumn: entry.panel.viewColumn ?? entry.viewColumn,
        };
      }
    }
    return undefined;
  }

  getDocumentForColumn(
    viewColumn: vscode.ViewColumn,
    uriKey: string,
  ): vscode.TextDocument | undefined {
    const entry = this.#findEntryForColumnAndUri(viewColumn, uriKey);
    if (entry === undefined || entry.confirmed.document.isClosed) {
      return undefined;
    }
    return entry.confirmed.document;
  }

  async requestAnchorFlush(
    viewColumn: vscode.ViewColumn,
    uri: vscode.Uri,
    timeoutMs: number = DEFAULT_FLUSH_TIMEOUT_MS,
  ): Promise<ScrollTarget | undefined> {
    const entry = this.#findEntryForColumnAndUri(viewColumn, uri.toString());
    if (entry === undefined || !entry.isReady || entry.pending !== undefined) {
      return undefined;
    }
    return entry.flusher.flush(
      entry.panel.webview,
      true,
      entry.confirmed.generation,
      entry.confirmed.uriKey,
      timeoutMs,
    );
  }

  async showDocument(
    document: vscode.TextDocument,
    viewColumn: vscode.ViewColumn,
    headingId: string | null = null,
  ): Promise<boolean> {
    const existing = this.#panelsByColumn.get(viewColumn);
    if (existing !== undefined) {
      return this.#reuseEntry(existing, document, viewColumn, headingId);
    }
    this.#createEntry(document, viewColumn, headingId);
    return true;
  }

  dispose(): void {
    this.#changeSubscription.dispose();
    for (const entry of Array.from(this.#entries)) {
      entry.panel.dispose();
    }
    if (this.#lastActiveContext) {
      this.#lastActiveContext = false;
      void vscode.commands.executeCommand('setContext', REUSABLE_ACTIVE_CONTEXT_KEY, false);
    }
  }

  #findEntryForColumnAndUri(
    viewColumn: vscode.ViewColumn,
    uriKey: string,
  ): ReusablePanelEntry | undefined {
    for (const entry of this.#entries) {
      if (entry.panel.active && !isRecovering(entry) && entry.confirmed.uriKey === uriKey) {
        return entry;
      }
    }
    const columnEntry = this.#panelsByColumn.get(viewColumn);
    if (
      columnEntry !== undefined &&
      !isRecovering(columnEntry) &&
      columnEntry.confirmed.uriKey === uriKey
    ) {
      return columnEntry;
    }
    return undefined;
  }

  #syncPanelPresentation(entry: ReusablePanelEntry): void {
    const roots =
      entry.pending === undefined
        ? entry.confirmed.allowedRoots
        : dedupeUris([entry.confirmed.allowedRoots, entry.pending.binding.allowedRoots]);
    entry.panel.title = entry.confirmed.title;
    // Assign a fresh options object so VS Code updates allowed localResourceRoots immediately.
    entry.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: this.#renderHost.getLocalResourceRoots(roots),
    };
    this.#syncActiveContext();
  }

  #createEntry(
    document: vscode.TextDocument,
    viewColumn: vscode.ViewColumn,
    headingId: string | null,
  ): void {
    const uriKey = document.uri.toString();
    const title = formatPanelTitle(document);
    const allowedRoots = this.#renderHost.getAllowedRoots(document.uri);
    const localResourceRoots = this.#renderHost.getLocalResourceRoots(allowedRoots);
    const panel = vscode.window.createWebviewPanel(
      REUSABLE_READING_VIEW_TYPE,
      title,
      { viewColumn, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots },
    );

    const initialGeneration = 1;
    const initialTarget = headingId === null ? (this.#anchorStore.getTarget(uriKey) ?? null) : null;
    const initial = this.#renderHost.renderBody(document, panel.webview, allowedRoots);
    panel.webview.html = this.#renderHost.buildHtml(
      panel.webview,
      initial.html,
      initialTarget,
      headingId,
      initialGeneration,
      uriKey,
    );

    const initialBinding: DocumentBinding = {
      document,
      uriKey,
      allowedRoots,
      title,
      generation: initialGeneration,
      version: document.version,
    };

    const entry: ReusablePanelEntry = {
      panel,
      flusher: new AnchorFlushController(),
      inFlightBindings: new Map(),
      viewColumn,
      confirmed: initialBinding,
      pending: undefined,
      nextGeneration: initialGeneration,
      isReady: false,
      deliveringGeneration: undefined,
      isRefreshing: false,
      missingFileNotified: false,
      debounceTimer: undefined,
      disposables: [],
    };
    this.#entries.add(entry);
    this.#panelsByColumn.set(viewColumn, entry);

    entry.disposables.push(
      panel.webview.onDidReceiveMessage((raw: unknown) => {
        this.#handleRawMessage(entry, raw);
      }),
      panel.onDidChangeViewState((event) => {
        this.#handleViewStateChanged(entry, event.webviewPanel);
      }),
      panel.onDidDispose(() => {
        this.#handleDisposed(entry);
      }),
    );
    this.#syncActiveContext();
  }

  #createPendingTarget(
    entry: ReusablePanelEntry,
    document: vscode.TextDocument,
    state: PendingRenderState,
    kind: PendingKind,
  ): PendingTarget {
    entry.nextGeneration += 1;
    const allowedRoots = this.#renderHost.getAllowedRoots(document.uri);
    const binding: DocumentBinding = {
      document,
      uriKey: document.uri.toString(),
      allowedRoots,
      title: formatPanelTitle(document),
      generation: entry.nextGeneration,
      version: document.version,
    };
    return {
      binding,
      state,
      kind,
      ackTimer: undefined,
      retryCount: 0,
    };
  }

  async #reuseEntry(
    entry: ReusablePanelEntry,
    document: vscode.TextDocument,
    viewColumn: vscode.ViewColumn,
    headingId: string | null,
  ): Promise<boolean> {
    clearEntryTimer(entry);
    clearAckTimer(entry.pending);
    entry.flusher.cancelAll();

    const uriKey = document.uri.toString();
    const target =
      headingId === null
        ? (this.#anchorStore.getTarget(uriKey) ?? {
            anchor: { line: 0, ratio: 0 },
            alignment: 'top',
          })
        : null;
    const renderState: PendingRenderState = { target, headingId, preserveScroll: false };
    const kind: PendingKind = uriKey !== entry.confirmed.uriKey ? 'switch' : 'update';
    const nextPending = this.#createPendingTarget(entry, document, renderState, kind);

    this.#reindexEntryColumn(entry, viewColumn);
    entry.pending = nextPending;
    entry.missingFileNotified = false;
    this.#syncPanelPresentation(entry);

    if (!entry.isReady) {
      entry.panel.reveal(viewColumn, false);
      this.#syncActiveContext();
      return true;
    }

    // Mark delivering before reveal so synchronous view-state events do not send a duplicate render.
    entry.deliveringGeneration = nextPending.binding.generation;
    entry.panel.reveal(viewColumn, false);
    this.#syncActiveContext();
    return this.#deliverPending(entry, nextPending);
  }

  async #postRenderMessage(
    entry: ReusablePanelEntry,
    binding: DocumentBinding,
    state: PendingRenderState,
  ): Promise<boolean> {
    const rendered = this.#renderHost.renderBody(
      binding.document,
      entry.panel.webview,
      binding.allowedRoots,
    );
    const message: HostToWebviewMessage = {
      type: 'render',
      generation: binding.generation,
      documentUri: binding.uriKey,
      html: rendered.html,
      isEmpty: rendered.isEmpty,
      emptyHint: EMPTY_HINT,
      target: state.target,
      headingId: state.headingId,
      preserveScroll: state.preserveScroll,
    };
    try {
      return await entry.panel.webview.postMessage(message);
    } catch {
      return false;
    }
  }

  async #deliverPending(entry: ReusablePanelEntry, target: PendingTarget): Promise<boolean> {
    const targetGeneration = target.binding.generation;
    entry.deliveringGeneration = targetGeneration;
    const sent = await this.#postRenderMessage(entry, target.binding, target.state);
    if (entry.deliveringGeneration === targetGeneration) {
      entry.deliveringGeneration = undefined;
    }
    if (
      !this.#entries.has(entry) ||
      entry.pending !== target ||
      target.binding.generation !== targetGeneration
    ) {
      return false;
    }
    if (sent) {
      entry.inFlightBindings.set(targetGeneration, target.binding);
      clearAckTimer(target);
      target.ackTimer = setTimeout(() => {
        void this.#handleRenderAckTimeout(entry, target, targetGeneration);
      }, this.#ackTimeoutMs);
      return true;
    }
    clearAckTimer(target);
    await this.#handleDeliveryFailureOrTimeout(entry, target, 'postFailed');
    return false;
  }

  async #handleRenderAckTimeout(
    entry: ReusablePanelEntry,
    target: PendingTarget,
    timedOutGeneration: number,
  ): Promise<void> {
    if (
      !this.#entries.has(entry) ||
      entry.pending !== target ||
      target.binding.generation !== timedOutGeneration
    ) {
      return;
    }
    target.ackTimer = undefined;
    await this.#handleDeliveryFailureOrTimeout(entry, target, 'ackTimeout');
  }

  async #handleDeliveryFailureOrTimeout(
    entry: ReusablePanelEntry,
    target: PendingTarget,
    reason: 'postFailed' | 'ackTimeout',
  ): Promise<void> {
    if (reason === 'ackTimeout' && target.retryCount < 1) {
      target.retryCount += 1;
      entry.nextGeneration += 1;
      target.binding = {
        ...target.binding,
        generation: entry.nextGeneration,
        version: target.binding.document.version,
      };
      this.#syncPanelPresentation(entry);
      await this.#deliverPending(entry, target);
      return;
    }
    if (target.kind === 'recover') {
      this.#rebuildPanelHtml(entry);
      return;
    }
    if (hasUnconfirmedInFlight(entry)) {
      await this.#beginRecovery(entry);
      return;
    }
    if (target.kind === 'switch') {
      entry.pending = undefined;
      this.#syncPanelPresentation(entry);
      return;
    }
    target.retryCount = 0;
  }

  async #beginRecovery(entry: ReusablePanelEntry): Promise<void> {
    clearEntryTimer(entry);
    clearAckTimer(entry.pending);
    const recoverTarget = this.#createPendingTarget(
      entry,
      entry.confirmed.document,
      {
        target: this.#anchorStore.getTarget(entry.confirmed.uriKey) ?? {
          anchor: { line: 0, ratio: 0 },
          alignment: 'top',
        },
        headingId: null,
        preserveScroll: false,
      },
      'recover',
    );
    entry.pending = recoverTarget;
    this.#syncPanelPresentation(entry);
    if (!entry.isReady) {
      return;
    }
    await this.#deliverPending(entry, recoverTarget);
  }

  #rebuildPanelHtml(entry: ReusablePanelEntry): void {
    clearEntryTimer(entry);
    clearAckTimer(entry.pending);
    entry.pending = undefined;
    entry.inFlightBindings.clear();
    entry.deliveringGeneration = undefined;
    entry.flusher.cancelAll();

    const doc = entry.confirmed.document;
    const uriKey = doc.uri.toString();
    const allowedRoots = this.#renderHost.getAllowedRoots(doc.uri);
    entry.nextGeneration += 1;
    const rebuildGeneration = entry.nextGeneration;
    entry.confirmed = {
      document: doc,
      uriKey,
      allowedRoots,
      title: formatPanelTitle(doc),
      generation: rebuildGeneration,
      version: doc.version,
    };
    entry.isReady = false;
    entry.panel.title = entry.confirmed.title;
    entry.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: this.#renderHost.getLocalResourceRoots(allowedRoots),
    };
    const target = this.#anchorStore.getTarget(uriKey) ?? {
      anchor: { line: 0, ratio: 0 },
      alignment: 'top',
    };
    const rendered = this.#renderHost.renderBody(doc, entry.panel.webview, allowedRoots);
    entry.panel.webview.html = this.#renderHost.buildHtml(
      entry.panel.webview,
      rendered.html,
      target,
      null,
      rebuildGeneration,
      uriKey,
    );
    this.#syncActiveContext();
  }

  #promoteConfirmed(entry: ReusablePanelEntry, binding: DocumentBinding): void {
    entry.confirmed = binding;
    pruneInFlightUpTo(entry.inFlightBindings, binding.generation);
    this.#syncPanelPresentation(entry);
  }

  #handleRenderAck(entry: ReusablePanelEntry, generation: number, uriKey: string): void {
    const pending = entry.pending;
    if (pending?.binding.generation === generation && pending.binding.uriKey === uriKey) {
      clearAckTimer(pending);
      const promoted = pending.binding;
      entry.pending = undefined;
      this.#promoteConfirmed(entry, promoted);
      return;
    }
    const inFlight = entry.inFlightBindings.get(generation);
    if (inFlight?.uriKey === uriKey && generation > entry.confirmed.generation) {
      this.#promoteConfirmed(entry, inFlight);
    }
  }

  #handleReadyMessage(entry: ReusablePanelEntry, generation: number, uriKey: string): void {
    entry.isReady = true;
    this.#handleRenderAck(entry, generation, uriKey);
    const pending = entry.pending;
    if (pending !== undefined && pending.ackTimer === undefined) {
      void this.#deliverPending(entry, pending);
    }
  }

  #handleRawMessage(entry: ReusablePanelEntry, raw: unknown): void {
    const message = parseWebviewToHostMessage(raw);
    if (message === undefined) {
      return;
    }
    if (message.type === 'ready') {
      this.#handleReadyMessage(entry, message.generation, message.documentUri);
      return;
    }
    if (message.type === 'renderAck') {
      this.#handleRenderAck(entry, message.generation, message.documentUri);
      return;
    }
    if (
      message.generation !== entry.confirmed.generation ||
      message.documentUri !== entry.confirmed.uriKey
    ) {
      return;
    }
    if (message.type === 'anchorFlushed') {
      const resolved = entry.flusher.resolve(
        message.requestId,
        message.generation,
        message.documentUri,
        message.target,
      );
      if (resolved) {
        this.#anchorStore.setTarget(entry.confirmed.uriKey, message.target);
      }
      return;
    }
    this.#handleMessage(entry, message);
  }

  #handleMessage(entry: ReusablePanelEntry, message: WebviewToHostMessage): void {
    switch (message.type) {
      case 'ready':
      case 'renderAck':
      case 'anchorFlushed':
        return;
      case 'anchorChanged':
        this.#anchorStore.setTarget(entry.confirmed.uriKey, message.target);
        return;
      case 'doubleClickBlock':
        this.#anchorStore.setTarget(entry.confirmed.uriKey, message.target);
        void this.#actions?.onRequestSourceSwitch(entry.confirmed.document.uri, message.line);
        return;
      case 'openLink':
        this.#renderHost.handleOpenLink(
          entry.confirmed.document.uri,
          entry.confirmed.allowedRoots,
          message.href,
          (targetUri, headingId) => this.#openMarkdownLinkInEntry(entry, targetUri, headingId),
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

  async #openMarkdownLinkInEntry(
    entry: ReusablePanelEntry,
    targetUri: vscode.Uri,
    headingId: string | null,
  ): Promise<void> {
    const sourceUriKey = entry.confirmed.uriKey;
    const sourceGeneration = entry.confirmed.generation;
    let targetDoc: vscode.TextDocument;
    try {
      targetDoc = await vscode.workspace.openTextDocument(targetUri);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not open "${targetUri.path}": ${detail}`,
      );
      return;
    }
    if (!this.#isConfirmedCurrent(entry, sourceUriKey, sourceGeneration)) {
      return;
    }
    await this.#reuseEntry(entry, targetDoc, entry.panel.viewColumn ?? entry.viewColumn, headingId);
  }

  #updateBoundDocumentRefs(entry: ReusablePanelEntry, document: vscode.TextDocument): boolean {
    const uriKey = document.uri.toString();
    let matched = false;
    if (entry.confirmed.uriKey === uriKey) {
      // Preserve confirmed.version until the updated content is rendered and acknowledged.
      entry.confirmed = { ...entry.confirmed, document };
      entry.missingFileNotified = false;
      matched = true;
    }
    if (entry.pending?.binding.uriKey === uriKey) {
      entry.pending.binding = { ...entry.pending.binding, document };
      matched = true;
    }
    return matched;
  }

  #handleDocumentChanged(document: vscode.TextDocument): void {
    const uriKey = document.uri.toString();
    for (const entry of this.#entries) {
      if (!this.#updateBoundDocumentRefs(entry, document)) {
        continue;
      }
      clearEntryTimer(entry);
      entry.debounceTimer = setTimeout(() => {
        entry.debounceTimer = undefined;
        if (!this.#entries.has(entry)) {
          return;
        }
        if (
          isRecovering(entry) ||
          (entry.pending !== undefined && entry.pending.binding.uriKey !== uriKey)
        ) {
          return;
        }
        const liveState: PendingRenderState = {
          target: null,
          headingId: null,
          preserveScroll: true,
        };
        if (entry.pending !== undefined) {
          clearAckTimer(entry.pending);
          entry.nextGeneration += 1;
          entry.pending.binding = {
            ...entry.pending.binding,
            document,
            generation: entry.nextGeneration,
            version: document.version,
          };
          entry.pending.state = liveState;
          if (entry.isReady) {
            void this.#deliverPending(entry, entry.pending);
          }
          return;
        }
        if (entry.confirmed.uriKey !== uriKey) {
          return;
        }
        const nextPending = this.#createPendingTarget(entry, document, liveState, 'update');
        entry.pending = nextPending;
        if (entry.isReady) {
          void this.#deliverPending(entry, nextPending);
        }
      }, CHANGE_DEBOUNCE_MS);
    }
  }

  #reindexEntryColumn(entry: ReusablePanelEntry, nextColumn: vscode.ViewColumn): void {
    if (entry.viewColumn === nextColumn) {
      this.#panelsByColumn.set(nextColumn, entry);
      return;
    }
    if (this.#panelsByColumn.get(entry.viewColumn) === entry) {
      this.#panelsByColumn.delete(entry.viewColumn);
    }
    const displaced = this.#panelsByColumn.get(nextColumn);
    entry.viewColumn = nextColumn;
    this.#panelsByColumn.set(nextColumn, entry);
    if (displaced !== undefined && displaced !== entry) {
      this.#detachEntry(displaced);
      displaced.panel.dispose();
    }
    this.#syncActiveContext();
  }

  #isConfirmedCurrent(
    entry: ReusablePanelEntry,
    expectedUriKey: string,
    expectedGeneration: number,
  ): boolean {
    return (
      this.#entries.has(entry) &&
      entry.confirmed.uriKey === expectedUriKey &&
      entry.confirmed.generation === expectedGeneration
    );
  }

  #isStillMissingTarget(
    entry: ReusablePanelEntry,
    expectedUriKey: string,
    expectedGeneration: number,
  ): boolean {
    return (
      this.#isConfirmedCurrent(entry, expectedUriKey, expectedGeneration) &&
      entry.isReady &&
      entry.pending === undefined &&
      entry.confirmed.document.isClosed
    );
  }

  async #reopenClosedDocument(entry: ReusablePanelEntry): Promise<vscode.TextDocument | undefined> {
    const expectedUriKey = entry.confirmed.uriKey;
    const expectedGeneration = entry.confirmed.generation;
    let reopened: vscode.TextDocument;
    try {
      reopened = await vscode.workspace.openTextDocument(entry.confirmed.document.uri);
    } catch (error) {
      if (this.#isStillMissingTarget(entry, expectedUriKey, expectedGeneration)) {
        return this.#handleMissingDocument(entry, expectedUriKey, expectedGeneration, error);
      }
      return undefined;
    }
    if (!this.#isConfirmedCurrent(entry, expectedUriKey, expectedGeneration)) {
      return undefined;
    }
    entry.missingFileNotified = false;
    this.#renderHost.invalidateDocumentCache(reopened.uri);
    return reopened;
  }

  #resolveRefreshTarget(
    entry: ReusablePanelEntry,
    reopenedDoc: vscode.TextDocument | undefined,
  ): PendingTarget | undefined {
    if (entry.pending !== undefined) {
      if (entry.pending.ackTimer !== undefined) {
        return undefined;
      }
      if (entry.pending.kind !== 'recover') {
        entry.pending.retryCount = 0;
      }
      entry.nextGeneration += 1;
      entry.pending.binding = {
        ...entry.pending.binding,
        generation: entry.nextGeneration,
        version: entry.pending.binding.document.version,
      };
      return entry.pending;
    }
    if (reopenedDoc !== undefined) {
      return this.#createPendingTarget(
        entry,
        reopenedDoc,
        { target: null, headingId: null, preserveScroll: true },
        'update',
      );
    }
    if (entry.confirmed.document.version !== entry.confirmed.version) {
      return this.#createPendingTarget(
        entry,
        entry.confirmed.document,
        { target: null, headingId: null, preserveScroll: true },
        'update',
      );
    }
    return undefined;
  }

  async #refreshEntryOnVisible(entry: ReusablePanelEntry): Promise<void> {
    if (
      !this.#entries.has(entry) ||
      entry.isRefreshing ||
      entry.deliveringGeneration !== undefined
    ) {
      return;
    }
    entry.isRefreshing = true;
    try {
      if (entry.pending === undefined && hasUnconfirmedInFlight(entry)) {
        await this.#beginRecovery(entry);
        return;
      }
      let reopenedDoc: vscode.TextDocument | undefined;
      if (entry.pending === undefined && entry.confirmed.document.isClosed) {
        reopenedDoc = await this.#reopenClosedDocument(entry);
        if (reopenedDoc === undefined) {
          return;
        }
      }
      const nextTarget = this.#resolveRefreshTarget(entry, reopenedDoc);
      if (nextTarget === undefined) {
        return;
      }
      clearEntryTimer(entry);
      entry.pending = nextTarget;
      this.#syncPanelPresentation(entry);
      if (!entry.isReady) {
        return;
      }
      await this.#deliverPending(entry, nextTarget);
    } finally {
      entry.isRefreshing = false;
    }
  }

  async #handleMissingDocument(
    entry: ReusablePanelEntry,
    expectedUriKey: string,
    expectedGeneration: number,
    error: unknown,
  ): Promise<vscode.TextDocument | undefined> {
    const expectedPath = entry.confirmed.document.uri.path;
    const detail = error instanceof Error ? error.message : String(error);
    let didAwaitWarning = false;
    if (!entry.missingFileNotified) {
      entry.missingFileNotified = true;
      didAwaitWarning = true;
      await vscode.window.showWarningMessage(
        `MD Reader could not reload "${expectedPath}" because it could not be opened: ${detail}`,
      );
    }
    if (!this.#isStillMissingTarget(entry, expectedUriKey, expectedGeneration)) {
      return undefined;
    }
    if (didAwaitWarning) {
      try {
        const reopened = await vscode.workspace.openTextDocument(entry.confirmed.document.uri);
        if (!this.#isStillMissingTarget(entry, expectedUriKey, expectedGeneration)) {
          return undefined;
        }
        entry.missingFileNotified = false;
        this.#renderHost.invalidateDocumentCache(reopened.uri);
        return reopened;
      } catch {
        if (!this.#isStillMissingTarget(entry, expectedUriKey, expectedGeneration)) {
          return undefined;
        }
      }
    }
    if (entry.confirmed.version === -1) {
      return undefined;
    }
    entry.nextGeneration += 1;
    const noticeBinding: DocumentBinding = {
      ...entry.confirmed,
      generation: entry.nextGeneration,
      version: -1,
    };
    entry.inFlightBindings.set(noticeBinding.generation, noticeBinding);
    const noticeMessage: HostToWebviewMessage = {
      type: 'render',
      generation: noticeBinding.generation,
      documentUri: expectedUriKey,
      html: this.#renderHost.renderNoticeHtml(
        `Unable to reload "${expectedPath}". The file may have been moved or deleted.`,
      ),
      isEmpty: true,
      emptyHint: EMPTY_HINT,
      target: null,
      headingId: null,
      preserveScroll: false,
    };
    try {
      const sent = await entry.panel.webview.postMessage(noticeMessage);
      if (!sent) {
        entry.inFlightBindings.delete(noticeBinding.generation);
      }
    } catch {
      entry.inFlightBindings.delete(noticeBinding.generation);
    }
    return undefined;
  }

  #handleViewStateChanged(entry: ReusablePanelEntry, webviewPanel: vscode.WebviewPanel): void {
    if (webviewPanel.viewColumn !== undefined && webviewPanel.viewColumn !== entry.viewColumn) {
      this.#reindexEntryColumn(entry, webviewPanel.viewColumn);
    }
    this.#syncActiveContext();
    if (webviewPanel.visible || webviewPanel.active) {
      void this.#refreshEntryOnVisible(entry);
    }
  }

  #detachEntry(entry: ReusablePanelEntry): void {
    clearEntryTimer(entry);
    clearAckTimer(entry.pending);
    entry.pending = undefined;
    entry.inFlightBindings.clear();
    entry.flusher.cancelAll();
    for (const disposable of entry.disposables) {
      disposable.dispose();
    }
    entry.disposables.length = 0;
    this.#entries.delete(entry);
    if (this.#panelsByColumn.get(entry.viewColumn) === entry) {
      this.#panelsByColumn.delete(entry.viewColumn);
    }
  }

  #handleDisposed(entry: ReusablePanelEntry): void {
    this.#detachEntry(entry);
    this.#syncActiveContext();
  }

  #syncActiveContext(): void {
    const isActive = this.getActiveSession() !== undefined;
    if (isActive !== this.#lastActiveContext) {
      this.#lastActiveContext = isActive;
      void vscode.commands.executeCommand('setContext', REUSABLE_ACTIVE_CONTEXT_KEY, isActive);
    }
  }
}
