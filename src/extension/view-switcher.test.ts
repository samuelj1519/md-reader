import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { ScrollTarget } from '../domain/anchor.ts';
import { AnchorStore } from './anchor-store.ts';
import { ViewSwitcher } from './view-switcher.ts';

const READING_VIEW_TYPE = 'mdReader.readingView';

interface MockUri {
  readonly scheme: string;
  readonly path: string;
  readonly toString: () => string;
}

interface MockPosition {
  readonly line: number;
  readonly character: number;
}

interface MockRange {
  readonly start: MockPosition;
  readonly end: MockPosition;
}

interface MockSelection {
  readonly anchor: MockPosition;
  readonly active: MockPosition;
}

interface MockTab {
  readonly input: unknown;
}

interface MockTabGroup {
  viewColumn: number;
  activeTab: MockTab | undefined;
  tabs: MockTab[];
}

interface MockTextEditor {
  readonly document: {
    readonly uri: MockUri;
    readonly languageId: string;
    readonly lineCount: number;
  };
  readonly viewColumn: number;
  readonly visibleRanges: readonly MockRange[];
  selection: MockSelection;
  readonly revealRange: ReturnType<typeof vi.fn>;
}

const hoisted = vi.hoisted(() => {
  class FakeTabInputText {
    readonly uri: MockUri;
    constructor(uri: MockUri) {
      this.uri = uri;
    }
  }

  class FakeTabInputCustom {
    readonly uri: MockUri;
    readonly viewType: string;
    constructor(uri: MockUri, viewType: string) {
      this.uri = uri;
      this.viewType = viewType;
    }
  }

  class FakePosition {
    readonly line: number;
    readonly character: number;
    constructor(line: number, character: number) {
      this.line = line;
      this.character = character;
    }
  }

  class FakeRange {
    readonly start: FakePosition;
    readonly end: FakePosition;
    constructor(start: FakePosition, end: FakePosition) {
      this.start = start;
      this.end = end;
    }
  }

  class FakeSelection {
    readonly anchor: FakePosition;
    readonly active: FakePosition;
    constructor(anchor: FakePosition, active: FakePosition) {
      this.anchor = anchor;
      this.active = active;
    }
  }

  const state: {
    activeTextEditor: MockTextEditor | undefined;
    activeTabGroup: MockTabGroup;
    allGroups: MockTabGroup[];
    commands: string[];
    reuseReadingTab: boolean | undefined;
  } = {
    activeTextEditor: undefined,
    activeTabGroup: { viewColumn: 1, activeTab: undefined, tabs: [] },
    allGroups: [],
    commands: [],
    reuseReadingTab: false,
  };

  const getCommands = vi.fn(async (): Promise<string[]> => state.commands);
  const executeCommand = vi.fn(
    async (_command: string, ..._args: readonly unknown[]): Promise<unknown> => undefined,
  );
  const showWarningMessage = vi.fn(
    async (_message: string): Promise<string | undefined> => undefined,
  );
  const showTextDocument = vi.fn(
    async (_doc: unknown, _options?: unknown): Promise<MockTextEditor | undefined> => undefined,
  );
  const openTextDocument = vi.fn(async (uri: MockUri) => ({
    uri,
    languageId: 'markdown',
    lineCount: 200,
  }));
  const closeTab = vi.fn(async (_tab: MockTab): Promise<boolean> => true);
  const getConfiguration = vi.fn(() => ({
    get: <T>(key: string, defaultValue: T): T => {
      if (key === 'reuseReadingTab' && state.reuseReadingTab !== undefined) {
        return state.reuseReadingTab as unknown as T;
      }
      return defaultValue;
    },
  }));

  return {
    FakeTabInputText,
    FakeTabInputCustom,
    FakePosition,
    FakeRange,
    FakeSelection,
    state,
    getCommands,
    executeCommand,
    showWarningMessage,
    showTextDocument,
    openTextDocument,
    closeTab,
    getConfiguration,
  };
});

vi.mock('vscode', () => ({
  TabInputText: hoisted.FakeTabInputText,
  TabInputCustom: hoisted.FakeTabInputCustom,
  Position: hoisted.FakePosition,
  Range: hoisted.FakeRange,
  Selection: hoisted.FakeSelection,
  TextEditorRevealType: {
    AtTop: 3,
    InCenter: 1,
  },
  commands: {
    getCommands: hoisted.getCommands,
    executeCommand: hoisted.executeCommand,
  },
  workspace: {
    getConfiguration: hoisted.getConfiguration,
    openTextDocument: hoisted.openTextDocument,
  },
  window: {
    get activeTextEditor(): MockTextEditor | undefined {
      return hoisted.state.activeTextEditor;
    },
    showWarningMessage: hoisted.showWarningMessage,
    showTextDocument: hoisted.showTextDocument,
    tabGroups: {
      get activeTabGroup(): MockTabGroup {
        return hoisted.state.activeTabGroup;
      },
      get all(): MockTabGroup[] {
        return hoisted.state.allGroups;
      },
      close: hoisted.closeTab,
    },
  },
}));

function makeUri(path: string): vscode.Uri {
  const uri: MockUri = {
    scheme: 'file',
    path,
    toString: () => `file://${path}`,
  };
  return uri as unknown as vscode.Uri;
}

function makeTextTab(uri: vscode.Uri): MockTab {
  return { input: new hoisted.FakeTabInputText(uri as unknown as MockUri) };
}

function makeReadingTab(uri: vscode.Uri, viewType = READING_VIEW_TYPE): MockTab {
  return { input: new hoisted.FakeTabInputCustom(uri as unknown as MockUri, viewType) };
}

function makeEditor(
  uri: vscode.Uri,
  options: {
    readonly viewColumn?: number;
    readonly topLine?: number;
    readonly endLine?: number;
    readonly cursorLine?: number;
    readonly lineCount?: number;
    readonly languageId?: string;
  } = {},
): MockTextEditor {
  const topLine = options.topLine ?? 0;
  const endLine = options.endLine ?? topLine + 30;
  const cursorLine = options.cursorLine ?? topLine;
  return {
    document: {
      uri: uri as unknown as MockUri,
      languageId: options.languageId ?? 'markdown',
      lineCount: options.lineCount ?? 200,
    },
    viewColumn: options.viewColumn ?? 1,
    visibleRanges: [
      new hoisted.FakeRange(
        new hoisted.FakePosition(topLine, 0),
        new hoisted.FakePosition(endLine, 0),
      ),
    ],
    selection: new hoisted.FakeSelection(
      new hoisted.FakePosition(cursorLine, 0),
      new hoisted.FakePosition(cursorLine, 0),
    ),
    revealRange: vi.fn(),
  };
}

function createHarness() {
  const anchorStore = new AnchorStore();
  const requestAnchorFlush = vi.fn(
    async (_uri: vscode.Uri): Promise<ScrollTarget | undefined> => undefined,
  );
  const focusAndScrollIfOpen = vi.fn(
    (_uri: vscode.Uri, _headingId: string | null): boolean => false,
  );
  const reusableShowDocument = vi.fn(
    async (
      _document: vscode.TextDocument,
      _viewColumn: vscode.ViewColumn,
      _headingId?: string | null,
    ): Promise<boolean> => true,
  );
  const reusableGetActiveSession = vi.fn(
    (): { readonly uri: vscode.Uri; readonly viewColumn: vscode.ViewColumn } | undefined =>
      undefined,
  );
  const reusableRequestAnchorFlush = vi.fn(
    async (_viewColumn: vscode.ViewColumn, _uri: vscode.Uri): Promise<ScrollTarget | undefined> =>
      undefined,
  );
  const reusableGetDocumentForColumn = vi.fn(
    (_viewColumn: vscode.ViewColumn, _uriKey: string): vscode.TextDocument | undefined => undefined,
  );
  const switcher = new ViewSwitcher(
    anchorStore,
    READING_VIEW_TYPE,
    {
      requestAnchorFlush,
      focusAndScrollIfOpen,
    },
    {
      showDocument: reusableShowDocument,
      getActiveSession: reusableGetActiveSession,
      requestAnchorFlush: reusableRequestAnchorFlush,
      getDocumentForColumn: reusableGetDocumentForColumn,
    },
  );
  return {
    anchorStore,
    requestAnchorFlush,
    focusAndScrollIfOpen,
    reusableShowDocument,
    reusableGetActiveSession,
    reusableRequestAnchorFlush,
    reusableGetDocumentForColumn,
    switcher,
  };
}

beforeEach(() => {
  hoisted.state.activeTextEditor = undefined;
  hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: undefined, tabs: [] };
  hoisted.state.allGroups = [hoisted.state.activeTabGroup];
  hoisted.state.commands = ['workbench.action.reopenTextEditor', 'moveActiveEditor'];
  hoisted.state.reuseReadingTab = false;

  hoisted.getCommands.mockImplementation(async () => hoisted.state.commands);
  hoisted.executeCommand.mockImplementation(async () => undefined);
  hoisted.showWarningMessage.mockImplementation(async () => undefined);
  hoisted.showTextDocument.mockImplementation(async () => undefined);
  hoisted.openTextDocument.mockImplementation(async (uri: MockUri) => ({
    uri,
    languageId: 'markdown',
    lineCount: 200,
  }));
  hoisted.closeTab.mockImplementation(async (tab: MockTab) => {
    hoisted.state.activeTabGroup.tabs = hoisted.state.activeTabGroup.tabs.filter(
      (item) => item !== tab,
    );
    return true;
  });
});

describe('ViewSwitcher.switchToReading', () => {
  it('opens reading view via vscode.openWith, closes old source tab, and restores tab position', async () => {
    const uri = makeUri('/docs/a.md');
    const otherTab1 = makeTextTab(makeUri('/docs/other1.md'));
    const oldTextTab = makeTextTab(uri);
    const otherTab2 = makeTextTab(makeUri('/docs/other2.md'));
    const readingTab = makeReadingTab(uri);
    const editor = makeEditor(uri, { viewColumn: 1, topLine: 42 });

    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldTextTab,
      tabs: [otherTab1, oldTextTab, otherTab2],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [otherTab1, oldTextTab, otherTab2, readingTab];
        hoisted.state.activeTabGroup.activeTab = readingTab;
      }
      return undefined;
    });

    const { anchorStore, switcher } = createHarness();
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);

    expect(anchorStore.getTarget(uri.toString())).toEqual({
      anchor: { line: 42, ratio: 0 },
      alignment: 'top',
    });
    expect(hoisted.executeCommand).toHaveBeenCalledWith(
      'vscode.openWith',
      uri,
      READING_VIEW_TYPE,
      1,
    );
    expect(hoisted.closeTab).toHaveBeenCalledTimes(1);
    expect(hoisted.closeTab).toHaveBeenCalledWith(oldTextTab);
    expect(hoisted.executeCommand).toHaveBeenCalledWith('moveActiveEditor', {
      to: 'position',
      by: 'tab',
      value: 2,
    });
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('skips moveActiveEditor when tab lands at originalIndex and swallows moveActiveEditor failures', async () => {
    const uri = makeUri('/docs/same-pos.md');
    const otherTab = makeTextTab(makeUri('/docs/other.md'));
    const oldTextTab = makeTextTab(uri);
    const readingTab = makeReadingTab(uri);
    const editor = makeEditor(uri, { viewColumn: 1, topLine: 10 });

    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldTextTab,
      tabs: [oldTextTab, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [oldTextTab, readingTab, otherTab];
        hoisted.state.activeTabGroup.activeTab = readingTab;
      }
      return undefined;
    });
    hoisted.closeTab.mockImplementation(async (tab: MockTab) => {
      hoisted.state.activeTabGroup.tabs = hoisted.state.activeTabGroup.tabs.filter(
        (item) => item !== tab,
      );
      return true;
    });

    const { switcher } = createHarness();
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);
    expect(hoisted.executeCommand).toHaveBeenCalledTimes(1);
    expect(hoisted.executeCommand).toHaveBeenCalledWith(
      'vscode.openWith',
      uri,
      READING_VIEW_TYPE,
      1,
    );

    // Second run where reading tab shifts and moveActiveEditor throws
    hoisted.executeCommand.mockClear();
    hoisted.closeTab.mockClear();
    const uri2 = makeUri('/docs/move-fail.md');
    const oldTextTab2 = makeTextTab(uri2);
    const readingTab2 = makeReadingTab(uri2);
    const editor2 = makeEditor(uri2, { viewColumn: 1, topLine: 5 });
    hoisted.state.activeTextEditor = editor2;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldTextTab2,
      tabs: [oldTextTab2, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [oldTextTab2, otherTab, readingTab2];
        hoisted.state.activeTabGroup.activeTab = readingTab2;
        return undefined;
      }
      if (command === 'moveActiveEditor') {
        throw new Error('move failed');
      }
      return undefined;
    });

    await expect(
      switcher.switchToReading(editor2 as unknown as vscode.TextEditor),
    ).resolves.toBeUndefined();
    expect(hoisted.executeCommand).toHaveBeenCalledWith('moveActiveEditor', {
      to: 'position',
      by: 'tab',
      value: 1,
    });
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('aborts when active editor changed or when invoked re-entrantly', async () => {
    const uri = makeUri('/docs/a.md');
    const otherUri = makeUri('/docs/b.md');
    const editor = makeEditor(uri);
    const otherEditor = makeEditor(otherUri);

    hoisted.state.activeTextEditor = otherEditor;
    const { switcher } = createHarness();
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);
    expect(hoisted.executeCommand).not.toHaveBeenCalled();

    // Re-entrancy check
    let resolveOpen!: () => void;
    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: makeTextTab(uri),
      tabs: [makeTextTab(uri)],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(
      async () =>
        new Promise<void>((resolve) => {
          resolveOpen = resolve;
        }),
    );

    const first = switcher.switchToReading(editor as unknown as vscode.TextEditor);
    const second = switcher.switchToReading(editor as unknown as vscode.TextEditor);
    resolveOpen();
    await Promise.all([first, second]);

    expect(hoisted.executeCommand).toHaveBeenCalledTimes(1);
  });

  it('keeps old source tab open when openWith throws or does not open a reading tab', async () => {
    const uri = makeUri('/docs/fail.md');
    const oldTextTab = makeTextTab(uri);
    const editor = makeEditor(uri);

    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: oldTextTab, tabs: [oldTextTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async () => {
      throw new Error('boom');
    });

    const { switcher } = createHarness();
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);
    expect(hoisted.closeTab).not.toHaveBeenCalled();
    expect(hoisted.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('boom'));

    hoisted.showWarningMessage.mockClear();
    hoisted.executeCommand.mockImplementation(async () => undefined);
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);
    expect(hoisted.closeTab).not.toHaveBeenCalled();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('skips moveActiveEditor when closing the old source tab returns false or throws', async () => {
    const uri = makeUri('/docs/close-false.md');
    const otherTab = makeTextTab(makeUri('/docs/other.md'));
    const oldTextTab = makeTextTab(uri);
    const readingTab = makeReadingTab(uri);
    const editor = makeEditor(uri, { viewColumn: 1, topLine: 15 });

    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldTextTab,
      tabs: [oldTextTab, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [oldTextTab, otherTab, readingTab];
        hoisted.state.activeTabGroup.activeTab = readingTab;
      }
      return undefined;
    });
    hoisted.closeTab.mockResolvedValueOnce(false);

    const { switcher } = createHarness();
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);

    expect(hoisted.closeTab).toHaveBeenCalledWith(oldTextTab);
    expect(hoisted.executeCommand).not.toHaveBeenCalledWith('moveActiveEditor', expect.anything());
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();

    // Closing throws
    hoisted.executeCommand.mockClear();
    hoisted.closeTab.mockClear();
    const uri2 = makeUri('/docs/close-throw.md');
    const oldTextTab2 = makeTextTab(uri2);
    const readingTab2 = makeReadingTab(uri2);
    const editor2 = makeEditor(uri2, { viewColumn: 1, topLine: 25 });

    hoisted.state.activeTextEditor = editor2;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldTextTab2,
      tabs: [oldTextTab2, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [oldTextTab2, otherTab, readingTab2];
        hoisted.state.activeTabGroup.activeTab = readingTab2;
      }
      return undefined;
    });
    hoisted.closeTab.mockRejectedValueOnce(new Error('close denied'));

    await expect(
      switcher.switchToReading(editor2 as unknown as vscode.TextEditor),
    ).resolves.toBeUndefined();

    expect(hoisted.closeTab).toHaveBeenCalledWith(oldTextTab2);
    expect(hoisted.executeCommand).not.toHaveBeenCalledWith('moveActiveEditor', expect.anything());
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });
});

describe('ViewSwitcher.switchToSource', () => {
  it('uses workbench.action.reopenTextEditor primary path, flushes anchor, and applies restore', async () => {
    const uri = makeUri('/docs/a.md');
    const readingTab = makeReadingTab(uri);
    const textTab = makeTextTab(uri);
    const restoredEditor = makeEditor(uri, { viewColumn: 1, topLine: 0, cursorLine: 0 });
    const callOrder: string[] = [];

    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: readingTab, tabs: [readingTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];

    const { anchorStore, requestAnchorFlush, switcher } = createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 80, ratio: 0 }, alignment: 'top' });
    requestAnchorFlush.mockImplementation(async () => {
      callOrder.push('flush');
      return undefined;
    });
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      callOrder.push(command);
      if (command === 'workbench.action.reopenTextEditor') {
        hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: textTab, tabs: [textTab] };
        hoisted.state.allGroups = [hoisted.state.activeTabGroup];
        hoisted.state.activeTextEditor = restoredEditor;
      }
      return undefined;
    });

    await switcher.switchToSource(uri, null);

    expect(callOrder).toEqual(['flush', 'workbench.action.reopenTextEditor']);
    expect(hoisted.closeTab).not.toHaveBeenCalled();
    expect(restoredEditor.revealRange).toHaveBeenCalledTimes(1);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('skips requestAnchorFlush when forceCursorLine is set and moves cursor to forced line', async () => {
    const uri = makeUri('/docs/dblclick.md');
    const readingTab = makeReadingTab(uri);
    const textTab = makeTextTab(uri);
    const restoredEditor = makeEditor(uri, { viewColumn: 1, topLine: 0, cursorLine: 0 });

    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: readingTab, tabs: [readingTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'workbench.action.reopenTextEditor') {
        hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: textTab, tabs: [textTab] };
        hoisted.state.allGroups = [hoisted.state.activeTabGroup];
        hoisted.state.activeTextEditor = restoredEditor;
      }
      return undefined;
    });

    const { requestAnchorFlush, switcher } = createHarness();
    await switcher.switchToSource(uri, 55);

    expect(requestAnchorFlush).not.toHaveBeenCalled();
    expect(restoredEditor.selection.active.line).toBe(55);
  });

  it('aborts without executing switch command if active tab changes during flush or getCommands', async () => {
    const uri = makeUri('/docs/a.md');
    const otherTab = makeTextTab(makeUri('/docs/other.md'));
    const readingTab = makeReadingTab(uri);

    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: readingTab, tabs: [readingTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];

    const { anchorStore, requestAnchorFlush, switcher } = createHarness();
    requestAnchorFlush.mockImplementation(async () => {
      hoisted.state.activeTabGroup.activeTab = otherTab;
      return undefined;
    });

    await switcher.switchToSource(uri, null);
    expect(hoisted.executeCommand).not.toHaveBeenCalled();
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();

    // Change during getCommands
    requestAnchorFlush.mockImplementation(async () => undefined);
    hoisted.state.activeTabGroup.activeTab = readingTab;
    hoisted.getCommands.mockImplementation(async () => {
      hoisted.state.activeTabGroup.activeTab = otherTab;
      return hoisted.state.commands;
    });

    await switcher.switchToSource(uri, null);
    expect(hoisted.executeCommand).not.toHaveBeenCalled();
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
  });

  it('clears pendingSourceRestore when primary path throws or is a silent no-op', async () => {
    const uri = makeUri('/docs/a.md');
    const readingTab = makeReadingTab(uri);
    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: readingTab, tabs: [readingTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async () => {
      throw new Error('reopen failed');
    });

    const { anchorStore, switcher } = createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 20, ratio: 0 }, alignment: 'top' });

    await switcher.switchToSource(uri, null);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('reopen failed'),
    );

    // Silent no-op: reading tab remains active
    hoisted.showWarningMessage.mockClear();
    hoisted.executeCommand.mockImplementation(async () => undefined);
    await switcher.switchToSource(uri, null);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('falls back to vscode.openWith default when reopenTextEditor is unavailable', async () => {
    const uri = makeUri('/docs/fallback.md');
    const otherTab1 = makeTextTab(makeUri('/docs/other1.md'));
    const oldReadingTab = makeReadingTab(uri);
    const otherTab2 = makeTextTab(makeUri('/docs/other2.md'));
    const newTextTab = makeTextTab(uri);
    const restoredEditor = makeEditor(uri, { viewColumn: 2, topLine: 0, cursorLine: 0 });

    hoisted.state.commands = ['moveActiveEditor'];
    hoisted.state.activeTabGroup = {
      viewColumn: 2,
      activeTab: oldReadingTab,
      tabs: [otherTab1, oldReadingTab, otherTab2],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTabGroup.tabs = [otherTab1, oldReadingTab, otherTab2, newTextTab];
        hoisted.state.activeTabGroup.activeTab = newTextTab;
        hoisted.state.activeTextEditor = restoredEditor;
      }
      return undefined;
    });

    const { anchorStore, requestAnchorFlush, switcher } = createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 35, ratio: 0 }, alignment: 'top' });

    await switcher.switchToSource(uri, null);

    expect(requestAnchorFlush).toHaveBeenCalledWith(uri);
    expect(hoisted.executeCommand).toHaveBeenCalledWith('vscode.openWith', uri, 'default', 2);
    expect(hoisted.closeTab).toHaveBeenCalledWith(oldReadingTab);
    expect(hoisted.executeCommand).toHaveBeenCalledWith('moveActiveEditor', {
      to: 'position',
      by: 'tab',
      value: 2,
    });
    expect(restoredEditor.revealRange).toHaveBeenCalledTimes(1);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 2)).toBeUndefined();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('clears pendingSourceRestore and keeps reading tab open if fallback fails or opens no text tab', async () => {
    const uri = makeUri('/docs/fallback-fail.md');
    const oldReadingTab = makeReadingTab(uri);

    hoisted.state.commands = [];
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldReadingTab,
      tabs: [oldReadingTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async () => {
      throw new Error('openWith failed');
    });

    const { anchorStore, switcher } = createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 12, ratio: 0 }, alignment: 'top' });

    await switcher.switchToSource(uri, null);
    expect(hoisted.closeTab).not.toHaveBeenCalled();
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('openWith failed'),
    );

    // Resolves without opening a text tab
    hoisted.showWarningMessage.mockClear();
    hoisted.executeCommand.mockImplementation(async () => undefined);
    await switcher.switchToSource(uri, null);
    expect(hoisted.closeTab).not.toHaveBeenCalled();
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('skips moveActiveEditor on fallback path when closing old reading tab returns false or throws', async () => {
    const uri = makeUri('/docs/fallback-close-false.md');
    const otherTab = makeTextTab(makeUri('/docs/other.md'));
    const oldReadingTab = makeReadingTab(uri);
    const newTextTab = makeTextTab(uri);
    const restoredEditor = makeEditor(uri, { viewColumn: 1, topLine: 0, cursorLine: 0 });

    hoisted.state.commands = ['moveActiveEditor'];
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldReadingTab,
      tabs: [oldReadingTab, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTabGroup.tabs = [oldReadingTab, otherTab, newTextTab];
        hoisted.state.activeTabGroup.activeTab = newTextTab;
        hoisted.state.activeTextEditor = restoredEditor;
      }
      return undefined;
    });
    hoisted.closeTab.mockResolvedValueOnce(false);

    const { anchorStore, switcher } = createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 30, ratio: 0 }, alignment: 'top' });

    await switcher.switchToSource(uri, null);

    expect(hoisted.closeTab).toHaveBeenCalledWith(oldReadingTab);
    expect(hoisted.executeCommand).not.toHaveBeenCalledWith('moveActiveEditor', expect.anything());
    expect(restoredEditor.revealRange).toHaveBeenCalledTimes(1);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();

    // Closing throws
    hoisted.executeCommand.mockClear();
    hoisted.closeTab.mockClear();
    const uri2 = makeUri('/docs/fallback-close-throw.md');
    const oldReadingTab2 = makeReadingTab(uri2);
    const newTextTab2 = makeTextTab(uri2);
    const restoredEditor2 = makeEditor(uri2, { viewColumn: 1, topLine: 0, cursorLine: 0 });

    hoisted.state.activeTextEditor = undefined;
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: oldReadingTab2,
      tabs: [oldReadingTab2, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTabGroup.tabs = [oldReadingTab2, otherTab, newTextTab2];
        hoisted.state.activeTabGroup.activeTab = newTextTab2;
        hoisted.state.activeTextEditor = restoredEditor2;
      }
      return undefined;
    });
    hoisted.closeTab.mockRejectedValueOnce(new Error('close denied'));
    anchorStore.setTarget(uri2.toString(), { anchor: { line: 40, ratio: 0 }, alignment: 'top' });

    await expect(switcher.switchToSource(uri2, null)).resolves.toBeUndefined();

    expect(hoisted.closeTab).toHaveBeenCalledWith(oldReadingTab2);
    expect(hoisted.executeCommand).not.toHaveBeenCalledWith('moveActiveEditor', expect.anything());
    expect(restoredEditor2.revealRange).toHaveBeenCalledTimes(1);
    expect(anchorStore.consumePendingSourceRestore(uri2.toString(), 1)).toBeUndefined();
    expect(hoisted.showWarningMessage).not.toHaveBeenCalled();
  });

  it('caches getCommands results across repeated switches on the same switcher', async () => {
    const uri = makeUri('/docs/cache.md');
    const readingTab = makeReadingTab(uri);
    const textTab = makeTextTab(uri);
    const editor = makeEditor(uri, { viewColumn: 1, topLine: 4 });
    const otherTab = makeTextTab(makeUri('/docs/other.md'));

    hoisted.state.commands = ['workbench.action.reopenTextEditor', 'moveActiveEditor'];
    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: readingTab, tabs: [readingTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'workbench.action.reopenTextEditor') {
        hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: textTab, tabs: [textTab] };
        hoisted.state.allGroups = [hoisted.state.activeTabGroup];
        hoisted.state.activeTextEditor = editor;
      } else if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [textTab, otherTab, readingTab];
        hoisted.state.activeTabGroup.activeTab = readingTab;
      }
      return undefined;
    });

    const { switcher } = createHarness();
    await switcher.switchToSource(uri, null);

    // Switch back to reading (triggers moveActiveEditor check)
    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: textTab,
      tabs: [textTab, otherTab],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.state.activeTextEditor = editor;
    await switcher.switchToReading(editor as unknown as vscode.TextEditor);

    // Switch to source a second time
    await switcher.switchToSource(uri, null);

    expect(hoisted.getCommands).toHaveBeenCalledTimes(1);
  });
});

describe('ViewSwitcher dual-mode (reusable reading tab)', () => {
  it('defaults to the reusable reading panel when mdReader.reuseReadingTab is unset', async () => {
    const uri = makeUri('/docs/default-mode.md');
    const editor = makeEditor(uri, { viewColumn: 1, topLine: 6 });
    const textTab = makeTextTab(uri);

    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = { viewColumn: 1, activeTab: textTab, tabs: [textTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.state.reuseReadingTab = undefined;

    const { reusableShowDocument, switcher } = createHarness();
    await switcher.openReadingView();

    expect(reusableShowDocument).toHaveBeenCalledWith(editor.document, 1, null);
    expect(hoisted.executeCommand).not.toHaveBeenCalled();
  });

  it('dispatches to reusable panel when mdReader.reuseReadingTab is enabled and responds to live config changes', async () => {
    const uri = makeUri('/docs/dual.md');
    const editor = makeEditor(uri, { viewColumn: 2, topLine: 18 });
    const textTab = makeTextTab(uri);
    const readingTab = makeReadingTab(uri);

    hoisted.state.activeTextEditor = editor;
    hoisted.state.activeTabGroup = { viewColumn: 2, activeTab: textTab, tabs: [textTab] };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    hoisted.state.reuseReadingTab = true;

    const { anchorStore, reusableShowDocument, switcher } = createHarness();
    await switcher.openReadingView();

    expect(reusableShowDocument).toHaveBeenCalledWith(editor.document, 2, null);
    expect(hoisted.executeCommand).not.toHaveBeenCalled();
    expect(anchorStore.getTarget(uri.toString())).toEqual({
      anchor: { line: 18, ratio: 0 },
      alignment: 'top',
    });

    // Disabling the setting takes effect immediately on the next switch.
    hoisted.state.reuseReadingTab = false;
    hoisted.executeCommand.mockImplementation(async (command: string) => {
      if (command === 'vscode.openWith') {
        hoisted.state.activeTextEditor = undefined;
        hoisted.state.activeTabGroup.tabs = [textTab, readingTab];
        hoisted.state.activeTabGroup.activeTab = readingTab;
      }
      return undefined;
    });

    await switcher.openReadingView();
    expect(reusableShowDocument).toHaveBeenCalledTimes(1);
    expect(hoisted.executeCommand).toHaveBeenCalledWith(
      'vscode.openWith',
      uri,
      READING_VIEW_TYPE,
      2,
    );
  });

  it('switches back from an active reusable panel even after reuseReadingTab is turned off', async () => {
    const uri = makeUri('/docs/reusable.md');
    const restoredEditor = makeEditor(uri, { viewColumn: 1, topLine: 0, cursorLine: 0 });
    let activeReusable = { uri, viewColumn: 1 };

    const {
      anchorStore,
      reusableGetActiveSession,
      reusableRequestAnchorFlush,
      reusableGetDocumentForColumn,
      switcher,
    } = createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 64, ratio: 0 }, alignment: 'top' });
    reusableGetActiveSession.mockImplementation(() =>
      activeReusable.uri === uri ? activeReusable : undefined,
    );
    reusableGetDocumentForColumn.mockReturnValue(
      restoredEditor.document as unknown as vscode.TextDocument,
    );
    hoisted.showTextDocument.mockImplementation(async () => {
      activeReusable = { uri: makeUri('/docs/none.md'), viewColumn: 99 };
      return restoredEditor;
    });

    // Setting was flipped back to false while reading in the reusable panel.
    hoisted.state.reuseReadingTab = false;
    await switcher.openSourceView();

    expect(reusableRequestAnchorFlush).toHaveBeenCalledWith(1, uri);
    expect(hoisted.showTextDocument).toHaveBeenCalledWith(restoredEditor.document, {
      viewColumn: 1,
      preserveFocus: false,
    });
    expect(hoisted.executeCommand).not.toHaveBeenCalled();
    expect(restoredEditor.revealRange).toHaveBeenCalledTimes(1);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
  });

  it('clears pendingSourceRestore when switching from reusable panel throws or stays active', async () => {
    const uri = makeUri('/docs/reusable-fail.md');
    const { anchorStore, reusableGetActiveSession, reusableRequestAnchorFlush, switcher } =
      createHarness();
    anchorStore.setTarget(uri.toString(), { anchor: { line: 10, ratio: 0 }, alignment: 'top' });
    reusableGetActiveSession.mockReturnValue({ uri, viewColumn: 1 });
    hoisted.showTextDocument.mockRejectedValueOnce(new Error('show failed'));

    await switcher.switchToSource(uri, 22);
    expect(reusableRequestAnchorFlush).not.toHaveBeenCalled();
    expect(hoisted.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('show failed'));
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();

    // No-op where reusable panel remains active after showTextDocument resolves.
    hoisted.showWarningMessage.mockClear();
    hoisted.showTextDocument.mockResolvedValueOnce(undefined);
    await switcher.switchToSource(uri, 22);
    expect(anchorStore.consumePendingSourceRestore(uri.toString(), 1)).toBeUndefined();
  });

  it('returns active reading document URI for reusable, custom, and non-reading views', () => {
    const reusableUri = makeUri('/docs/reusable-active.md');
    const customUri = makeUri('/docs/custom-active.md');
    const { reusableGetActiveSession, switcher } = createHarness();

    expect(switcher.getActiveReadingDocumentUri()).toBeUndefined();

    hoisted.state.activeTabGroup = {
      viewColumn: 1,
      activeTab: makeReadingTab(customUri),
      tabs: [makeReadingTab(customUri)],
    };
    hoisted.state.allGroups = [hoisted.state.activeTabGroup];
    expect(switcher.getActiveReadingDocumentUri()).toBe(customUri);

    reusableGetActiveSession.mockReturnValue({ uri: reusableUri, viewColumn: 1 });
    expect(switcher.getActiveReadingDocumentUri()).toBe(reusableUri);
  });
});
