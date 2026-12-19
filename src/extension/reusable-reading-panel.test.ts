import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import { AnchorStore } from './anchor-store.ts';
import { CHANGE_DEBOUNCE_MS, ReadingRenderHost } from './reading-render-host.ts';
import {
  DEFAULT_RENDER_ACK_TIMEOUT_MS,
  REUSABLE_ACTIVE_CONTEXT_KEY,
  REUSABLE_READING_VIEW_TYPE,
  ReusableReadingPanelManager,
} from './reusable-reading-panel.ts';

interface FakeUri {
  readonly scheme: string;
  readonly path: string;
  readonly fsPath: string;
  readonly query: string;
  readonly fragment: string;
  readonly toString: () => string;
  readonly with: (change: { path?: string; query?: string; fragment?: string }) => FakeUri;
}

interface FakeDocument {
  readonly uri: FakeUri;
  version: number;
  isClosed: boolean;
  text: string;
  readonly getText: () => string;
}

interface FakeWebview {
  readonly cspSource: string;
  html: string;
  options: { enableScripts?: boolean; localResourceRoots?: readonly FakeUri[] };
  readonly asWebviewUri: (uri: FakeUri) => FakeUri;
  readonly postMessage: ReturnType<typeof vi.fn<(msg: unknown) => Promise<boolean>>>;
  readonly onDidReceiveMessage: (listener: (msg: unknown) => void) => { dispose: () => void };
  emitMessage: (msg: unknown) => void;
}

interface FakePanel {
  readonly viewType: string;
  title: string;
  viewColumn: number | undefined;
  active: boolean;
  visible: boolean;
  disposed: boolean;
  readonly webview: FakeWebview;
  readonly reveal: ReturnType<typeof vi.fn<(col?: number, preserveFocus?: boolean) => void>>;
  readonly dispose: ReturnType<typeof vi.fn<() => void>>;
  readonly onDidChangeViewState: (listener: (event: { webviewPanel: FakePanel }) => void) => {
    dispose: () => void;
  };
  readonly onDidDispose: (listener: () => void) => { dispose: () => void };
  emitViewState: (active: boolean, viewColumn?: number, visible?: boolean) => void;
}

const hoisted = vi.hoisted(() => {
  const panels: FakePanel[] = [];
  const docChangeListeners = new Set<(event: { document: FakeDocument }) => void>();
  const workspaceFolders = new Map<string, FakeUri>();

  const makeUri = (rawPath: string, scheme = 'file'): FakeUri => {
    const normalized = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    return {
      scheme,
      path: normalized,
      fsPath: normalized,
      query: '',
      fragment: '',
      toString: () => `${scheme}://${normalized}`,
      with: (change) => makeUri(change.path ?? normalized, scheme),
    };
  };

  const joinPath = (base: FakeUri, ...segments: string[]): FakeUri => {
    const parts = base.path.split('/').filter((segment) => segment.length > 0);
    for (const segment of segments) {
      for (const piece of segment.split('/')) {
        if (piece.length === 0 || piece === '.') {
          continue;
        }
        if (piece === '..') {
          parts.pop();
        } else {
          parts.push(piece);
        }
      }
    }
    return makeUri(`/${parts.join('/')}`, base.scheme);
  };

  const createFakePanel = (
    viewType: string,
    title: string,
    showOptions: { viewColumn: number },
    options: { enableScripts?: boolean; localResourceRoots?: readonly FakeUri[] },
  ): FakePanel => {
    let htmlValue = '';
    let htmlWrites = 0;
    const messageListeners = new Set<(msg: unknown) => void>();
    const viewStateListeners = new Set<(event: { webviewPanel: FakePanel }) => void>();
    const disposeListeners = new Set<() => void>();

    const webview: FakeWebview = {
      cspSource: 'vscode-webview://test',
      get html() {
        return htmlValue;
      },
      set html(value: string) {
        htmlWrites += 1;
        htmlValue = value;
      },
      options,
      asWebviewUri: (uri) => makeUri(`/wv${uri.path}`, 'https'),
      postMessage: vi.fn(async () => true),
      onDidReceiveMessage: (listener) => {
        messageListeners.add(listener);
        return {
          dispose: () => {
            messageListeners.delete(listener);
          },
        };
      },
      emitMessage: (msg) => {
        for (const listener of messageListeners) {
          listener(msg);
        }
      },
    };
    Object.defineProperty(webview, '__htmlWrites', { get: () => htmlWrites });

    const panel: FakePanel = {
      viewType,
      title,
      viewColumn: showOptions.viewColumn,
      active: true,
      visible: true,
      disposed: false,
      webview,
      reveal: vi.fn((col?: number) => {
        if (col !== undefined) {
          panel.viewColumn = col;
        }
        panel.active = true;
      }),
      dispose: vi.fn(() => {
        if (panel.disposed) {
          return;
        }
        panel.disposed = true;
        panel.active = false;
        for (const listener of Array.from(disposeListeners)) {
          listener();
        }
      }),
      onDidChangeViewState: (listener) => {
        viewStateListeners.add(listener);
        return {
          dispose: () => {
            viewStateListeners.delete(listener);
          },
        };
      },
      onDidDispose: (listener) => {
        disposeListeners.add(listener);
        return {
          dispose: () => {
            disposeListeners.delete(listener);
          },
        };
      },
      emitViewState: (active, nextCol, visible = active) => {
        panel.active = active;
        panel.visible = visible;
        if (nextCol !== undefined) {
          panel.viewColumn = nextCol;
        }
        for (const listener of viewStateListeners) {
          listener({ webviewPanel: panel });
        }
      },
    };
    panels.push(panel);
    return panel;
  };

  const createWebviewPanel = vi.fn(createFakePanel);
  const executeCommand = vi.fn(async () => undefined);
  const openExternal = vi.fn(async () => true);
  const writeClipboard = vi.fn(async () => undefined);
  const openTextDocument = vi.fn(async (uri: FakeUri): Promise<FakeDocument> => {
    const text = `# Doc ${uri.path}`;
    return {
      uri,
      version: 1,
      isClosed: false,
      text,
      getText: () => text,
    };
  });
  const showWarningMessage = vi.fn(async () => undefined);
  const getWorkspaceFolder = vi.fn((uri: FakeUri) => {
    for (const [prefix, folderUri] of workspaceFolders.entries()) {
      if (uri.path.startsWith(prefix)) {
        return { uri: folderUri };
      }
    }
    return undefined;
  });

  const onDidChangeTextDocument = vi.fn((listener: (event: { document: FakeDocument }) => void) => {
    docChangeListeners.add(listener);
    return {
      dispose: () => {
        docChangeListeners.delete(listener);
      },
    };
  });

  return {
    panels,
    docChangeListeners,
    workspaceFolders,
    makeUri,
    joinPath,
    createWebviewPanel,
    executeCommand,
    openExternal,
    writeClipboard,
    openTextDocument,
    showWarningMessage,
    getWorkspaceFolder,
    onDidChangeTextDocument,
  };
});

vi.mock('vscode', () => ({
  Uri: {
    joinPath: hoisted.joinPath,
    parse: (raw: string) => hoisted.makeUri(raw, 'https'),
  },
  window: {
    createWebviewPanel: hoisted.createWebviewPanel,
    showWarningMessage: hoisted.showWarningMessage,
  },
  workspace: {
    getWorkspaceFolder: hoisted.getWorkspaceFolder,
    openTextDocument: hoisted.openTextDocument,
    onDidChangeTextDocument: hoisted.onDidChangeTextDocument,
  },
  commands: {
    executeCommand: hoisted.executeCommand,
  },
  env: {
    openExternal: hoisted.openExternal,
    clipboard: {
      writeText: hoisted.writeClipboard,
    },
  },
}));

function makeDoc(rawPath: string, text: string, version = 1): FakeDocument {
  const uri = hoisted.makeUri(rawPath);
  return {
    uri,
    version,
    isClosed: false,
    text,
    getText() {
      return this.text;
    },
  };
}

function getHtmlWrites(webview: FakeWebview): number {
  return Reflect.get(webview, '__htmlWrites') as number;
}

function createManager(ackTimeoutMs: number = DEFAULT_RENDER_ACK_TIMEOUT_MS) {
  const anchorStore = new AnchorStore();
  const extUri = hoisted.makeUri('/ext', 'virtual');
  const renderHost = new ReadingRenderHost(extUri as unknown as vscode.Uri, anchorStore);
  const manager = new ReusableReadingPanelManager(anchorStore, renderHost, ackTimeoutMs);
  return { anchorStore, renderHost, manager };
}

beforeEach(() => {
  hoisted.panels.length = 0;
  hoisted.docChangeListeners.clear();
  hoisted.workspaceFolders.clear();
  hoisted.createWebviewPanel.mockClear();
  hoisted.executeCommand.mockClear();
  hoisted.openExternal.mockClear();
  hoisted.writeClipboard.mockClear();
  hoisted.openTextDocument.mockReset();
  hoisted.openTextDocument.mockImplementation(async (uri: FakeUri): Promise<FakeDocument> => {
    const text = `# Doc ${uri.path}`;
    return {
      uri,
      version: 1,
      isClosed: false,
      text,
      getText: () => text,
    };
  });
  hoisted.showWarningMessage.mockClear();
  hoisted.getWorkspaceFolder.mockClear();
  hoisted.onDidChangeTextDocument.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe('ReusableReadingPanelManager', () => {
  it('creates one retained panel per column and sets active context key', async () => {
    const { manager } = createManager();
    const doc = makeDoc('/ws1/docs/readme.md', '# Hello');

    await manager.showDocument(doc as unknown as vscode.TextDocument, 1, null);

    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(hoisted.createWebviewPanel).toHaveBeenCalledWith(
      REUSABLE_READING_VIEW_TYPE,
      'MD Reader: readme.md',
      { viewColumn: 1, preserveFocus: false },
      expect.objectContaining({ enableScripts: true, retainContextWhenHidden: true }),
    );
    expect(manager.getActiveSession()).toEqual({ uri: doc.uri, viewColumn: 1 });
    expect(hoisted.executeCommand).toHaveBeenCalledWith(
      'setContext',
      REUSABLE_ACTIVE_CONTEXT_KEY,
      true,
    );

    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    expect(panel?.webview.html).toContain('data-generation="1"');
    expect(panel?.webview.html).toContain(`data-document-uri="${doc.uri.toString()}"`);
    panel?.emitViewState(false);
    expect(manager.getActiveSession()).toBeUndefined();
    expect(hoisted.executeCommand).toHaveBeenCalledWith(
      'setContext',
      REUSABLE_ACTIVE_CONTEXT_KEY,
      false,
    );

    // Separate column gets its own retained panel.
    const doc2 = makeDoc('/ws2/notes.md', '# Side');
    await manager.showDocument(doc2 as unknown as vscode.TextDocument, 2, null);
    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(2);
    expect(manager.getActiveSession()).toEqual({ uri: doc2.uri, viewColumn: 2 });
  });

  it('reuses the panel across documents, updates title and localResourceRoots, and does not rewrite html', async () => {
    hoisted.workspaceFolders.set('/ws1/', hoisted.makeUri('/ws1'));
    hoisted.workspaceFolders.set('/ws2/', hoisted.makeUri('/ws2'));

    const { anchorStore, manager } = createManager();
    const docA = makeDoc('/ws1/a/first.md', '![img](../assets/a.png)');
    const docB = makeDoc('/ws2/b/second.md', '![img](../assets/b.png)');
    anchorStore.setTarget(docB.uri.toString(), {
      anchor: { line: 12, ratio: 0.4 },
      alignment: 'baseline',
    });

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });
    expect(panel ? getHtmlWrites(panel.webview) : 0).toBe(1);

    const ok = await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    expect(ok).toBe(true);

    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(panel ? getHtmlWrites(panel.webview) : 0).toBe(1);
    expect(panel?.reveal).toHaveBeenCalledWith(1, false);

    // Before renderAck, title and active session stay on confirmed docA while roots include both.
    expect(panel?.title).toBe('MD Reader: first.md');
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    const transitionRoots = (panel?.webview.options.localResourceRoots ?? []).map(
      (uri) => uri.path,
    );
    expect(transitionRoots).toContain('/ws1/a');
    expect(transitionRoots).toContain('/ws2/b');

    const sent = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      type: string;
      generation: number;
      documentUri: string;
      preserveScroll: boolean;
      target: unknown;
      headingId: string | null;
      html: string;
    };
    expect(sent.type).toBe('render');
    expect(sent.generation).toBe(2);
    expect(sent.documentUri).toBe(docB.uri.toString());
    expect(sent.preserveScroll).toBe(false);
    expect(sent.target).toEqual({ anchor: { line: 12, ratio: 0.4 }, alignment: 'baseline' });
    expect(sent.headingId).toBeNull();
    expect(sent.html).toContain('/wv/ws2/assets/b.png');

    // After renderAck, title/session promote to docB and roots narrow to docB only.
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: 2,
      documentUri: docB.uri.toString(),
    });
    expect(panel?.title).toBe('MD Reader: second.md');
    expect(manager.getActiveSession()).toEqual({ uri: docB.uri, viewColumn: 1 });
    const rootPaths = (panel?.webview.options.localResourceRoots ?? []).map((uri) => uri.path);
    expect(rootPaths).toContain('/ext/dist');
    expect(rootPaths).toContain('/ws2/b');
    expect(rootPaths).toContain('/ws2');
    expect(rootPaths).not.toContain('/ws1/a');
    expect(rootPaths).not.toContain('/ws1');
  });

  it('queues reuse render if called again before initial ready arrives', async () => {
    const { manager } = createManager();
    const docA = makeDoc('/ws/a.md', '# A');
    const docB = makeDoc('/ws/b.md', '# B');

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();

    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, 'intro');
    expect(panel?.webview.postMessage).not.toHaveBeenCalled();

    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });
    await Promise.resolve();
    const sent = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      type: string;
      generation: number;
      documentUri: string;
      headingId: string | null;
      preserveScroll: boolean;
      html: string;
    };
    expect(sent.type).toBe('render');
    expect(sent.generation).toBe(2);
    expect(sent.documentUri).toBe(docB.uri.toString());
    expect(sent.headingId).toBe('intro');
    expect(sent.preserveScroll).toBe(false);
    expect(sent.html).toContain('>B<');
  });

  it('flushes anchor without disposing panel and recreates after user closes it', async () => {
    const { anchorStore, manager } = createManager();
    const doc = makeDoc('/ws/guide.md', '# Guide');

    await manager.showDocument(doc as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: doc.uri.toString() });

    const flushPromise = manager.requestAnchorFlush(1, doc.uri as unknown as vscode.Uri, 500);
    const sent = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      requestId: string;
      generation: number;
    };
    expect(sent.requestId).toBe('flush-1-1');
    expect(sent.generation).toBe(1);

    const flushedTarget = { anchor: { line: 18, ratio: 0.25 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'anchorFlushed',
      generation: 1,
      documentUri: doc.uri.toString(),
      requestId: sent.requestId,
      target: flushedTarget,
    });

    await expect(flushPromise).resolves.toEqual(flushedTarget);
    expect(anchorStore.getTarget(doc.uri.toString())).toEqual(flushedTarget);
    expect(panel?.disposed).toBe(false);

    // User closes the panel; next showDocument creates a new one.
    panel?.dispose();
    expect(manager.getActiveSession()).toBeUndefined();
    expect(hoisted.executeCommand).toHaveBeenLastCalledWith(
      'setContext',
      REUSABLE_ACTIVE_CONTEXT_KEY,
      false,
    );

    await manager.showDocument(doc as unknown as vscode.TextDocument, 1, null);
    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(2);
  });

  it('debounces live edits only for the currently bound document', async () => {
    vi.useFakeTimers();
    const { manager } = createManager();
    const doc = makeDoc('/ws/live.md', '# V1', 1);
    const otherDoc = makeDoc('/ws/other.md', '# Other', 1);

    await manager.showDocument(doc as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: doc.uri.toString() });

    for (const listener of hoisted.docChangeListeners) {
      listener({ document: otherDoc });
    }
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    expect(panel?.webview.postMessage).not.toHaveBeenCalled();

    doc.text = '# V2';
    doc.version = 2;
    for (const listener of hoisted.docChangeListeners) {
      listener({ document: doc });
    }
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    const sent = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      type: string;
      generation: number;
      documentUri: string;
      preserveScroll: boolean;
      html: string;
    };
    expect(sent.type).toBe('render');
    expect(sent.generation).toBe(2);
    expect(sent.documentUri).toBe(doc.uri.toString());
    expect(sent.preserveScroll).toBe(true);
    expect(sent.html).toContain('>V2<');
  });

  it('navigates local markdown links inside the same reusable panel, blocks escapes, and forwards double clicks', async () => {
    hoisted.workspaceFolders.set('/ws/', hoisted.makeUri('/ws'));
    const { manager } = createManager();
    const onRequestSourceSwitch = vi.fn(async () => undefined);
    manager.setActions({ onRequestSourceSwitch });

    const doc = makeDoc('/ws/docs/index.md', '# Index');
    await manager.showDocument(doc as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: doc.uri.toString() });

    // Escaping path is ignored.
    panel?.webview.emitMessage({
      type: 'openLink',
      generation: 1,
      documentUri: doc.uri.toString(),
      href: '../../outside.md',
    });
    await Promise.resolve();
    expect(hoisted.openTextDocument).not.toHaveBeenCalled();

    // External link opens via env.openExternal.
    panel?.webview.emitMessage({
      type: 'openLink',
      generation: 1,
      documentUri: doc.uri.toString(),
      href: 'https://example.com',
    });
    expect(hoisted.openExternal).toHaveBeenCalledTimes(1);

    // Valid relative .md link with heading reuses the same panel.
    panel?.webview.emitMessage({
      type: 'openLink',
      generation: 1,
      documentUri: doc.uri.toString(),
      href: '../other/chapter.md#setup',
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(hoisted.openTextDocument).toHaveBeenCalledTimes(1);
    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(panel?.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'render',
        generation: 2,
        documentUri: 'file:///ws/other/chapter.md',
        headingId: 'setup',
        preserveScroll: false,
      }),
    );
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: 2,
      documentUri: 'file:///ws/other/chapter.md',
    });
    expect(panel?.title).toBe('MD Reader: chapter.md');

    // Double-click requests source switch for the currently bound document.
    const dblTarget = { anchor: { line: 9, ratio: 0.1 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'doubleClickBlock',
      generation: 2,
      documentUri: 'file:///ws/other/chapter.md',
      line: 9,
      target: dblTarget,
    });
    expect(onRequestSourceSwitch).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/ws/other/chapter.md' }),
      9,
    );
  });

  it('drops stale messages and timed-out flush replies from previous generations', async () => {
    vi.useFakeTimers();
    const { anchorStore, manager } = createManager();
    const onRequestSourceSwitch = vi.fn(async () => undefined);
    manager.setActions({ onRequestSourceSwitch });

    const docA = makeDoc('/ws/a.md', '# A');
    const docB = makeDoc('/ws/b.md', '# B');
    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });

    const timedOutFlush = manager.requestAnchorFlush(1, docA.uri as unknown as vscode.Uri, 50);
    const flushMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as { requestId: string };
    vi.advanceTimersByTime(60);
    await expect(timedOutFlush).resolves.toBeUndefined();

    // Switch to docB (generation 2).
    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: 2,
      documentUri: docB.uri.toString(),
    });

    // Late messages from docA (generation 1) must be ignored.
    const staleTarget = { anchor: { line: 99, ratio: 0.5 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'anchorChanged',
      generation: 1,
      documentUri: docA.uri.toString(),
      target: staleTarget,
    });
    panel?.webview.emitMessage({
      type: 'anchorFlushed',
      generation: 1,
      documentUri: docA.uri.toString(),
      requestId: flushMsg.requestId,
      target: staleTarget,
    });
    panel?.webview.emitMessage({
      type: 'doubleClickBlock',
      generation: 1,
      documentUri: docA.uri.toString(),
      line: 99,
      target: staleTarget,
    });
    panel?.webview.emitMessage({
      type: 'openLink',
      generation: 1,
      documentUri: docA.uri.toString(),
      href: 'https://stale.example',
    });

    expect(anchorStore.getTarget(docB.uri.toString())).toBeUndefined();
    expect(anchorStore.getTarget(docA.uri.toString())).toBeUndefined();
    expect(onRequestSourceSwitch).not.toHaveBeenCalled();
    expect(hoisted.openExternal).not.toHaveBeenCalled();

    // Late reply for timed-out flush even on matching generation must not overwrite anchorStore.
    const lateFlush = manager.requestAnchorFlush(1, docB.uri as unknown as vscode.Uri, 50);
    const lateFlushMsg = panel?.webview.postMessage.mock.calls[2]?.[0] as { requestId: string };
    vi.advanceTimersByTime(60);
    await expect(lateFlush).resolves.toBeUndefined();
    panel?.webview.emitMessage({
      type: 'anchorFlushed',
      generation: 2,
      documentUri: docB.uri.toString(),
      requestId: lateFlushMsg.requestId,
      target: staleTarget,
    });
    expect(anchorStore.getTarget(docB.uri.toString())).toBeUndefined();
  });

  it('rolls back binding when switching render postMessage returns false or rejects, and retries live edits on visible', async () => {
    vi.useFakeTimers();
    hoisted.workspaceFolders.set('/ws1/', hoisted.makeUri('/ws1'));
    hoisted.workspaceFolders.set('/ws2/', hoisted.makeUri('/ws2'));

    const { anchorStore, manager } = createManager();
    const docA = makeDoc('/ws1/a.md', '# A', 1);
    const docB = makeDoc('/ws2/b.md', '# B', 1);

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });

    // postMessage returns false -> rollback to docA.
    panel?.webview.postMessage.mockResolvedValueOnce(false);
    const failedSwitch = await manager.showDocument(
      docB as unknown as vscode.TextDocument,
      1,
      null,
    );
    expect(failedSwitch).toBe(false);
    expect(panel?.title).toBe('MD Reader: a.md');
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    const rootPathsAfterFalse = (panel?.webview.options.localResourceRoots ?? []).map(
      (uri) => uri.path,
    );
    expect(rootPathsAfterFalse).toContain('/ws1');
    expect(rootPathsAfterFalse).not.toContain('/ws2');

    // Generation rolled back to 1, so docA messages still accepted.
    const docATarget = { anchor: { line: 4, ratio: 0.2 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'anchorChanged',
      generation: 1,
      documentUri: docA.uri.toString(),
      target: docATarget,
    });
    expect(anchorStore.getTarget(docA.uri.toString())).toEqual(docATarget);

    // postMessage rejects -> rollback to docA.
    panel?.webview.postMessage.mockRejectedValueOnce(new Error('channel closed'));
    const rejectedSwitch = await manager.showDocument(
      docB as unknown as vscode.TextDocument,
      1,
      null,
    );
    expect(rejectedSwitch).toBe(false);
    expect(panel?.title).toBe('MD Reader: a.md');
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });

    // Failed same-document live edit retries when panel becomes visible again.
    panel?.webview.postMessage.mockResolvedValueOnce(false);
    docA.text = '# A updated';
    docA.version = 2;
    for (const listener of hoisted.docChangeListeners) {
      listener({ document: docA });
    }
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    await flushMicrotasks();

    panel?.webview.postMessage.mockClear();
    panel?.webview.postMessage.mockResolvedValueOnce(true);
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();

    expect(panel?.webview.postMessage).toHaveBeenCalledTimes(1);
    const retryMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      type: string;
      documentUri: string;
      html: string;
    };
    expect(retryMsg.type).toBe('render');
    expect(retryMsg.documentUri).toBe(docA.uri.toString());
    expect(retryMsg.html).toContain('>A updated<');

    // Unconfirmed render does not spam duplicates before ack timeout, and retries after timeout.
    panel?.webview.postMessage.mockClear();
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(panel?.webview.postMessage).not.toHaveBeenCalled();

    vi.advanceTimersByTime(DEFAULT_RENDER_ACK_TIMEOUT_MS);
    await flushMicrotasks();
    expect(panel?.webview.postMessage).toHaveBeenCalledTimes(1);

    const retryCall = panel?.webview.postMessage.mock.calls[0]?.[0] as
      { generation: number } | undefined;
    expect(retryCall).toBeDefined();
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: retryCall?.generation ?? 0,
      documentUri: docA.uri.toString(),
    });
    panel?.webview.postMessage.mockClear();
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(panel?.webview.postMessage).not.toHaveBeenCalled();
  });

  it('merges panels on cross-column move without leaving duplicates or creating a third panel', async () => {
    const { manager } = createManager();
    const doc1 = makeDoc('/ws/col1.md', '# One');
    const doc2 = makeDoc('/ws/col2.md', '# Two');
    const doc3 = makeDoc('/ws/col3.md', '# Three');

    await manager.showDocument(doc1 as unknown as vscode.TextDocument, 1, null);
    await manager.showDocument(doc2 as unknown as vscode.TextDocument, 2, null);
    const panel1 = hoisted.panels[0];
    const panel2 = hoisted.panels[1];
    expect(panel1).toBeDefined();
    expect(panel2).toBeDefined();

    // Drag panel1 from column 1 to column 2, displacing panel2.
    panel1?.emitViewState(true, 2, true);
    expect(panel2?.disposed).toBe(true);
    expect(panel1?.disposed).toBe(false);
    expect(manager.getActiveSession()).toEqual({ uri: doc1.uri, viewColumn: 2 });

    // Showing a doc in column 2 reuses panel1 (no 3rd panel created).
    await manager.showDocument(doc3 as unknown as vscode.TextDocument, 2, null);
    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(2);
    const col2Msg = panel1?.webview.postMessage.mock.calls[0]?.[0] as
      { generation: number; documentUri: string } | undefined;
    // panel1 isn't ready yet so it queues pending; confirm via ready + renderAck.
    panel1?.webview.emitMessage({
      type: 'ready',
      generation: 1,
      documentUri: doc1.uri.toString(),
    });
    await flushMicrotasks();
    const queuedMsg = panel1?.webview.postMessage.mock.calls[0]?.[0] as {
      generation: number;
      documentUri: string;
    };
    expect(col2Msg).toBeUndefined();
    panel1?.webview.emitMessage({
      type: 'renderAck',
      generation: queuedMsg.generation,
      documentUri: queuedMsg.documentUri,
    });
    expect(panel1?.title).toBe('MD Reader: col3.md');

    // Column 1 mapping was cleared, so showing in column 1 creates 1 new panel for column 1.
    await manager.showDocument(doc1 as unknown as vscode.TextDocument, 1, null);
    expect(hoisted.createWebviewPanel).toHaveBeenCalledTimes(3);
  });

  it('reloads closed or stale-version documents on visible and handles deleted files gracefully', async () => {
    const { manager } = createManager();
    const doc = makeDoc('/ws/reopen.md', '# Old', 1);

    await manager.showDocument(doc as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: doc.uri.toString() });

    // Stale version while hidden triggers re-render on visible.
    doc.text = '# New Version';
    doc.version = 2;
    panel?.emitViewState(false, 1, false);
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();

    const staleMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      generation: number;
      html: string;
    };
    expect(staleMsg.html).toContain('>New Version<');
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: staleMsg.generation,
      documentUri: doc.uri.toString(),
    });

    // Closed document is reopened on visible.
    doc.isClosed = true;
    const reopenedDoc = makeDoc('/ws/reopen.md', '# From Disk', 3);
    hoisted.openTextDocument.mockResolvedValueOnce(reopenedDoc);
    panel?.webview.postMessage.mockClear();
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();

    expect(hoisted.openTextDocument).toHaveBeenCalledWith(doc.uri);
    const reopenedMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      generation: number;
      html: string;
    };
    expect(reopenedMsg.html).toContain('>From Disk<');
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: reopenedMsg.generation,
      documentUri: reopenedDoc.uri.toString(),
    });

    // Deleted file warns once and shows notice without crashing.
    reopenedDoc.isClosed = true;
    hoisted.openTextDocument.mockRejectedValue(new Error('ENOENT'));
    panel?.webview.postMessage.mockClear();
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(hoisted.showWarningMessage).toHaveBeenCalledTimes(1);
    const noticeMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      generation: number;
      isEmpty: boolean;
      html: string;
    };
    expect(noticeMsg.isEmpty).toBe(true);
    expect(noticeMsg.html).toContain('moved or deleted');
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: noticeMsg.generation,
      documentUri: reopenedDoc.uri.toString(),
    });

    // Second failure does not spam warnings.
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(hoisted.showWarningMessage).toHaveBeenCalledTimes(1);

    // Restoring file recovers cleanly.
    const restoredDoc = makeDoc('/ws/reopen.md', '# Restored', 4);
    hoisted.openTextDocument.mockResolvedValueOnce(restoredDoc);
    panel?.webview.postMessage.mockClear();
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    const restoredMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      isEmpty: boolean;
      html: string;
    };
    expect(restoredMsg.isEmpty).toBe(false);
    expect(restoredMsg.html).toContain('>Restored<');
  });

  it('keeps confirmed docA until renderAck, reconciles in-flight docB when docC fails, and handles ack timeout retry/rollback', async () => {
    vi.useFakeTimers();
    hoisted.workspaceFolders.set('/ws1/', hoisted.makeUri('/ws1'));
    hoisted.workspaceFolders.set('/ws2/', hoisted.makeUri('/ws2'));
    hoisted.workspaceFolders.set('/ws3/', hoisted.makeUri('/ws3'));

    const { manager } = createManager(200);
    const docA = makeDoc('/ws1/a.md', '# A', 1);
    const docB = makeDoc('/ws2/b.md', '# B', 1);
    const docC = makeDoc('/ws3/c.md', '# C', 1);

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });

    // Major 1a: A -> B posted (true) without renderAck keeps external queries on A.
    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    expect(manager.getDocumentForColumn(1, docA.uri.toString())).toBe(docA);
    expect(manager.getDocumentForColumn(1, docB.uri.toString())).toBeUndefined();
    expect(panel?.title).toBe('MD Reader: a.md');
    await expect(
      manager.requestAnchorFlush(1, docA.uri as unknown as vscode.Uri, 50),
    ).resolves.toBeUndefined();

    // Major 1b (i): B is in-flight, C fails immediately (false) -> enters recovery (safe undefined),
    // late B ack reconciles confirmed to B while recovery A resync is still pending, and resync ack finishes cleanly.
    panel?.webview.postMessage.mockResolvedValueOnce(false);
    await expect(
      manager.showDocument(docC as unknown as vscode.TextDocument, 1, null),
    ).resolves.toBe(false);
    expect(manager.getActiveSession()).toBeUndefined();
    const resyncAfterCFail = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as {
      generation: number;
      documentUri: string;
    };
    expect(resyncAfterCFail.documentUri).toBe(docA.uri.toString());

    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: 2,
      documentUri: docB.uri.toString(),
    });
    expect(panel?.title).toBe('MD Reader: b.md');
    expect(manager.getActiveSession()).toBeUndefined();

    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: resyncAfterCFail.generation,
      documentUri: docA.uri.toString(),
    });
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    expect(panel?.title).toBe('MD Reader: a.md');

    // Major 1b (ii): B -> A posted, A's ack arrives while C is pending, then C fails -> stays on A.
    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const msgA = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as
      { generation: number } | undefined;
    expect(msgA).toBeDefined();
    const genA = msgA?.generation ?? 0;
    let resolveC!: (value: boolean) => void;
    panel?.webview.postMessage.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveC = resolve;
        }),
    );
    const cPromise = manager.showDocument(docC as unknown as vscode.TextDocument, 1, null);
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: genA,
      documentUri: docA.uri.toString(),
    });
    resolveC(false);
    await expect(cPromise).resolves.toBe(false);
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    expect(panel?.title).toBe('MD Reader: a.md');

    // Major 1c: ack timeout retries once with fresh generation; second timeout enters recovery and posts A resync.
    panel?.webview.postMessage.mockClear();
    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    const firstBMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as
      { generation: number } | undefined;
    expect(firstBMsg).toBeDefined();
    const firstBGen = firstBMsg?.generation ?? 0;

    vi.advanceTimersByTime(200);
    await flushMicrotasks();
    expect(panel?.webview.postMessage).toHaveBeenCalledTimes(2);
    const retryB = panel?.webview.postMessage.mock.calls[1]?.[0] as {
      generation: number;
      documentUri: string;
    };
    expect(retryB.documentUri).toBe(docB.uri.toString());
    expect(retryB.generation).toBeGreaterThan(firstBGen);

    vi.advanceTimersByTime(200);
    await flushMicrotasks();
    expect(panel?.webview.postMessage).toHaveBeenCalledTimes(3);
    const resyncA = panel?.webview.postMessage.mock.calls[2]?.[0] as {
      generation: number;
      documentUri: string;
    };
    expect(resyncA.documentUri).toBe(docA.uri.toString());
    expect(resyncA.generation).toBeGreaterThan(retryB.generation);
    // During recovery, external queries safely return undefined until renderAck confirms.
    expect(manager.getActiveSession()).toBeUndefined();
    expect(panel?.title).toBe('MD Reader: a.md');
    const finalRoots = (panel?.webview.options.localResourceRoots ?? []).map((uri) => uri.path);
    expect(finalRoots).toContain('/ws1');
    expect(finalRoots).not.toContain('/ws2');

    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: resyncA.generation,
      documentUri: docA.uri.toString(),
    });
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
  });

  it('enters recovery when retry postMessage returns false and rebuilds HTML if recovery fails', async () => {
    vi.useFakeTimers();
    const { anchorStore, manager } = createManager(200);
    const docA = makeDoc('/ws1/a.md', '# A', 1);
    const docB = makeDoc('/ws2/b.md', '# B', 1);
    hoisted.workspaceFolders.set('/ws1/', hoisted.makeUri('/ws1'));
    hoisted.workspaceFolders.set('/ws2/', hoisted.makeUri('/ws2'));

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });

    // Case 1: A -> B posted (true), timeout retry of B returns false -> enters recovery (posts A), ack restores A.
    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    panel?.webview.postMessage.mockResolvedValueOnce(false);
    vi.advanceTimersByTime(200);
    await flushMicrotasks();

    // Recovery is now active: external queries return undefined, and A resync was posted.
    expect(manager.getActiveSession()).toBeUndefined();
    expect(manager.getDocumentForColumn(1, docA.uri.toString())).toBeUndefined();
    const recoverMsg = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as {
      generation: number;
      documentUri: string;
    };
    expect(recoverMsg.documentUri).toBe(docA.uri.toString());

    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: recoverMsg.generation,
      documentUri: docA.uri.toString(),
    });
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    const aTarget = { anchor: { line: 3, ratio: 0.1 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'anchorChanged',
      generation: recoverMsg.generation,
      documentUri: docA.uri.toString(),
      target: aTarget,
    });
    expect(anchorStore.getTarget(docA.uri.toString())).toEqual(aTarget);

    // Case 2: recovery postMessage also fails (false) -> falls back to rebuilding HTML without disposing panel.
    const htmlWritesBefore = panel ? getHtmlWrites(panel.webview) : 0;
    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    panel?.webview.postMessage.mockResolvedValueOnce(false); // retry B fails
    panel?.webview.postMessage.mockResolvedValueOnce(false); // recovery A fails
    vi.advanceTimersByTime(200);
    await flushMicrotasks();

    expect(panel?.disposed).toBe(false);
    expect(panel ? getHtmlWrites(panel.webview) : 0).toBe(htmlWritesBefore + 1);
    expect(manager.getActiveSession()).toEqual({ uri: docA.uri, viewColumn: 1 });
    const genMatch = /data-generation="(\d+)"/.exec(panel?.webview.html ?? '');
    const rebuiltGen = Number(genMatch?.[1] ?? '0');
    expect(rebuiltGen).toBeGreaterThan(recoverMsg.generation);

    panel?.webview.emitMessage({
      type: 'ready',
      generation: rebuiltGen,
      documentUri: docA.uri.toString(),
    });
    const rebuiltTarget = { anchor: { line: 7, ratio: 0.2 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'anchorChanged',
      generation: rebuiltGen,
      documentUri: docA.uri.toString(),
      target: rebuiltTarget,
    });
    expect(anchorStore.getTarget(docA.uri.toString())).toEqual(rebuiltTarget);
  });

  it('recovers same-document generation mismatch after late ack and on panel reactivation', async () => {
    vi.useFakeTimers();
    const { anchorStore, manager } = createManager(200);
    const docA = makeDoc('/ws/a.md', '# A', 1);
    const docB = makeDoc('/ws/b.md', '# B', 1);

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });

    // A -> B posts B(2); timeout 1 retries B(3); late ack for B(2) promotes confirmed to B(2) while B(3) is still in-flight.
    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    const msgB2 = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as
      { generation: number } | undefined;
    expect(msgB2).toBeDefined();
    const genB2 = msgB2?.generation ?? 0;
    vi.advanceTimersByTime(200);
    await flushMicrotasks();
    const msgB3 = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as
      { generation: number } | undefined;
    expect(msgB3).toBeDefined();
    const genB3 = msgB3?.generation ?? 0;
    expect(genB3).toBeGreaterThan(genB2);

    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: genB2,
      documentUri: docB.uri.toString(),
    });
    expect(manager.getActiveSession()).toEqual({ uri: docB.uri, viewColumn: 1 });

    // Timeout 2 fires for B(3): detects same-doc generation mismatch (3 !== 2) and enters recovery posting B(4).
    vi.advanceTimersByTime(200);
    await flushMicrotasks();
    expect(manager.getActiveSession()).toBeUndefined();
    const genB4 = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as {
      generation: number;
      documentUri: string;
    };
    expect(genB4.documentUri).toBe(docB.uri.toString());
    expect(genB4.generation).toBeGreaterThan(genB3);

    // After recovery ack, B(4) anchorChanged is accepted.
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: genB4.generation,
      documentUri: docB.uri.toString(),
    });
    expect(manager.getActiveSession()).toEqual({ uri: docB.uri, viewColumn: 1 });
    const bTarget = { anchor: { line: 15, ratio: 0.3 }, alignment: 'baseline' as const };
    panel?.webview.emitMessage({
      type: 'anchorChanged',
      generation: genB4.generation,
      documentUri: docB.uri.toString(),
      target: bTarget,
    });
    expect(anchorStore.getTarget(docB.uri.toString())).toEqual(bTarget);

    // Reactivating panel when an unconfirmed update failed triggers recovery/retry cleanly.
    panel?.webview.postMessage.mockResolvedValueOnce(false);
    docB.text = '# B v2';
    docB.version = 2;
    for (const listener of hoisted.docChangeListeners) {
      listener({ document: docB });
    }
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    await flushMicrotasks();

    panel?.webview.postMessage.mockClear();
    panel?.webview.postMessage.mockResolvedValueOnce(true);
    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(panel?.webview.postMessage).toHaveBeenCalledTimes(1);
    const reactivatedMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      generation: number;
      html: string;
    };
    expect(reactivatedMsg.html).toContain('>B v2<');
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: reactivatedMsg.generation,
      documentUri: docB.uri.toString(),
    });
    expect(manager.getActiveSession()).toEqual({ uri: docB.uri, viewColumn: 1 });
  });

  it('does not overwrite healthy docB or send notice if deleted docA recovers during warning dialog', async () => {
    const { manager } = createManager();
    const docA = makeDoc('/ws/deleted.md', '# A', 1);
    const docB = makeDoc('/ws/healthy.md', '# B', 1);

    await manager.showDocument(docA as unknown as vscode.TextDocument, 1, null);
    const panel = hoisted.panels[0];
    expect(panel).toBeDefined();
    panel?.webview.emitMessage({ type: 'ready', generation: 1, documentUri: docA.uri.toString() });

    // Case 1: switch to confirmed docB while warning dialog for deleted docA is open.
    docA.isClosed = true;
    let dismissWarning!: () => void;
    hoisted.openTextDocument.mockRejectedValueOnce(new Error('ENOENT'));
    hoisted.showWarningMessage.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          dismissWarning = () => {
            resolve(undefined);
          };
        }),
    );

    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(hoisted.showWarningMessage).toHaveBeenCalledTimes(1);

    await manager.showDocument(docB as unknown as vscode.TextDocument, 1, null);
    const docBMsg = panel?.webview.postMessage.mock.calls.at(-1)?.[0] as { generation: number };
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: docBMsg.generation,
      documentUri: docB.uri.toString(),
    });
    panel?.webview.postMessage.mockClear();

    dismissWarning();
    await flushMicrotasks();
    expect(panel?.webview.postMessage).not.toHaveBeenCalled();
    expect(manager.getActiveSession()).toEqual({ uri: docB.uri, viewColumn: 1 });

    // Case 2: docB becomes openable again while warning dialog is open -> immediately renders recovered content.
    docB.isClosed = true;
    let dismissWarning2!: () => void;
    hoisted.openTextDocument.mockRejectedValueOnce(new Error('ENOENT'));
    hoisted.showWarningMessage.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          dismissWarning2 = () => {
            resolve(undefined);
          };
        }),
    );

    panel?.emitViewState(true, 1, true);
    await flushMicrotasks();
    expect(hoisted.showWarningMessage).toHaveBeenCalledTimes(2);

    panel?.webview.postMessage.mockClear();
    const recoveredDocB = makeDoc('/ws/healthy.md', '# B back', 2);
    hoisted.openTextDocument.mockResolvedValueOnce(recoveredDocB);
    dismissWarning2();
    await flushMicrotasks();
    expect(panel?.webview.postMessage).toHaveBeenCalledTimes(1);
    const recoveredMsg = panel?.webview.postMessage.mock.calls[0]?.[0] as {
      generation: number;
      documentUri: string;
      html: string;
    };
    expect(recoveredMsg.documentUri).toBe(docB.uri.toString());
    expect(recoveredMsg.html).toContain('>B back<');
    panel?.webview.emitMessage({
      type: 'renderAck',
      generation: recoveredMsg.generation,
      documentUri: docB.uri.toString(),
    });
    expect(manager.getDocumentForColumn(1, docB.uri.toString())).toBe(recoveredDocB);
  });
});
