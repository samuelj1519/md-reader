import * as vscode from 'vscode';
import { baselineLineToTopLine, shouldSyncCursor } from '../domain/anchor.ts';
import type { AnchorStore, SourceRestoreRequest } from './anchor-store.ts';
import type { ReadingViewProvider } from './reading-view-provider.ts';
import type { ReusableReadingPanelManager } from './reusable-reading-panel.ts';

const OPEN_WITH_COMMAND = 'vscode.openWith';
const REOPEN_TEXT_EDITOR_COMMAND = 'workbench.action.reopenTextEditor';
const MOVE_ACTIVE_EDITOR_COMMAND = 'moveActiveEditor';
const DEFAULT_TEXT_EDITOR_VIEW_ID = 'default';
const DEFAULT_VISIBLE_LINE_COUNT = 40;
const SOURCE_RESTORE_TTL_MS = 5000;

type ReadingViewHost = Pick<ReadingViewProvider, 'requestAnchorFlush' | 'focusAndScrollIfOpen'>;
type ReusableReadingHost = Pick<
  ReusableReadingPanelManager,
  'showDocument' | 'getActiveSession' | 'requestAnchorFlush' | 'getDocumentForColumn'
>;

type ActiveReadingSession =
  | {
      readonly kind: 'reusable';
      readonly uri: vscode.Uri;
      readonly viewColumn: vscode.ViewColumn;
    }
  | {
      readonly kind: 'custom';
      readonly uri: vscode.Uri;
      readonly viewColumn: vscode.ViewColumn;
    };

function isReuseReadingTabEnabled(): boolean {
  return vscode.workspace.getConfiguration('mdReader').get<boolean>('reuseReadingTab', true);
}

interface TabMatch {
  readonly tab: vscode.Tab;
  readonly index: number;
}

function isTextTabForUri(tab: vscode.Tab, uriKey: string): boolean {
  return tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uriKey;
}

function isReadingTabForUri(tab: vscode.Tab, viewType: string, uriKey: string): boolean {
  return (
    tab.input instanceof vscode.TabInputCustom &&
    tab.input.viewType === viewType &&
    tab.input.uri.toString() === uriKey
  );
}

function findTabGroup(viewColumn: vscode.ViewColumn): vscode.TabGroup | undefined {
  const { activeTabGroup, all } = vscode.window.tabGroups;
  if (activeTabGroup.viewColumn === viewColumn) {
    return activeTabGroup;
  }
  return all.find((group) => group.viewColumn === viewColumn);
}

function findTabInGroup(
  group: vscode.TabGroup | undefined,
  predicate: (tab: vscode.Tab) => boolean,
): TabMatch | undefined {
  if (group === undefined) {
    return undefined;
  }
  if (group.activeTab !== undefined && predicate(group.activeTab)) {
    const activeIndex = group.tabs.indexOf(group.activeTab);
    return { tab: group.activeTab, index: activeIndex };
  }
  const index = group.tabs.findIndex(predicate);
  const matched = index >= 0 ? group.tabs[index] : undefined;
  return matched === undefined ? undefined : { tab: matched, index };
}

async function closeTabIfPresent(
  group: vscode.TabGroup,
  previousTab: vscode.Tab | undefined,
  predicate: (tab: vscode.Tab) => boolean,
): Promise<boolean> {
  if (previousTab === undefined) {
    return true;
  }
  const tabToClose = group.tabs.find((tab) => tab === previousTab) ?? group.tabs.find(predicate);
  if (tabToClose === undefined) {
    return true;
  }
  try {
    return await vscode.window.tabGroups.close(tabToClose);
  } catch {
    return false;
  }
}

async function restoreTabPositionIfNeeded(
  viewColumn: vscode.ViewColumn,
  originalIndex: number,
  isTargetTab: (tab: vscode.Tab) => boolean,
  checkCommand: (commandId: string) => Promise<boolean>,
): Promise<void> {
  if (originalIndex < 0) {
    return;
  }
  const group = findTabGroup(viewColumn);
  const current = findTabInGroup(group, isTargetTab);
  if (
    group === undefined ||
    current === undefined ||
    current.index === originalIndex ||
    vscode.window.tabGroups.activeTabGroup.viewColumn !== viewColumn ||
    group.activeTab !== current.tab
  ) {
    return;
  }
  if (!(await checkCommand(MOVE_ACTIVE_EDITOR_COMMAND))) {
    return;
  }
  const activeGroup = vscode.window.tabGroups.activeTabGroup;
  if (
    activeGroup.viewColumn !== viewColumn ||
    activeGroup.activeTab === undefined ||
    !isTargetTab(activeGroup.activeTab)
  ) {
    return;
  }
  try {
    await vscode.commands.executeCommand(MOVE_ACTIVE_EDITOR_COMMAND, {
      to: 'position',
      by: 'tab',
      value: originalIndex + 1,
    });
  } catch {
    return;
  }
}

function clampLine(line: number, document: vscode.TextDocument): number {
  if (document.lineCount <= 0) {
    return 0;
  }
  const safeLine = Number.isFinite(line) ? Math.floor(line) : 0;
  return Math.max(0, Math.min(safeLine, document.lineCount - 1));
}

function getVisibleLineCount(editor: vscode.TextEditor): number {
  const range = editor.visibleRanges[0];
  if (range === undefined) {
    return DEFAULT_VISIBLE_LINE_COUNT;
  }
  return Math.max(1, range.end.line - range.start.line + 1);
}

function applyRestoreRequest(editor: vscode.TextEditor, request: SourceRestoreRequest): void {
  const { document } = editor;
  const visibleLineCount = getVisibleLineCount(editor);
  const anchorLine = clampLine(request.target.anchor.line, document);
  const rawTopLine =
    request.target.alignment === 'baseline'
      ? baselineLineToTopLine(anchorLine, visibleLineCount)
      : anchorLine;
  const topLine = clampLine(rawTopLine, document);
  const expectedVisible = {
    startLine: topLine,
    endLine: Math.min(document.lineCount - 1, topLine + visibleLineCount - 1),
  };

  if (request.forceCursorLine !== null) {
    const targetLine = clampLine(request.forceCursorLine, document);
    const pos = new vscode.Position(targetLine, 0);
    editor.selection = new vscode.Selection(pos, pos);
    if (shouldSyncCursor(targetLine, expectedVisible)) {
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    } else {
      const topPos = new vscode.Position(topLine, 0);
      editor.revealRange(new vscode.Range(topPos, topPos), vscode.TextEditorRevealType.AtTop);
    }
    return;
  }

  if (shouldSyncCursor(editor.selection.active.line, expectedVisible)) {
    const cursorPos = new vscode.Position(anchorLine, 0);
    editor.selection = new vscode.Selection(cursorPos, cursorPos);
  }
  const topPos = new vscode.Position(topLine, 0);
  editor.revealRange(new vscode.Range(topPos, topPos), vscode.TextEditorRevealType.AtTop);
}

/** Handles switching between the Markdown source editor and reading view (custom or reusable). */
export class ViewSwitcher {
  readonly #anchorStore: AnchorStore;
  readonly #readingViewType: string;
  readonly #readingViewProvider: ReadingViewHost;
  readonly #reusablePanels: ReusableReadingHost;
  #availableCommandsPromise: Promise<ReadonlySet<string>> | undefined;
  #isSwitching = false;

  constructor(
    anchorStore: AnchorStore,
    readingViewType: string,
    readingViewProvider: ReadingViewHost,
    reusablePanels: ReusableReadingHost,
  ) {
    this.#anchorStore = anchorStore;
    this.#readingViewType = readingViewType;
    this.#readingViewProvider = readingViewProvider;
    this.#reusablePanels = reusablePanels;
  }

  async #hasCommand(commandId: string): Promise<boolean> {
    this.#availableCommandsPromise ??= Promise.resolve(vscode.commands.getCommands(true)).then(
      (commands) => new Set(commands),
    );
    const lookup = this.#availableCommandsPromise;
    try {
      const commands = await lookup;
      return commands.has(commandId);
    } catch (error) {
      if (this.#availableCommandsPromise === lookup) {
        this.#availableCommandsPromise = undefined;
      }
      throw error;
    }
  }

  async #runExclusiveSwitch(task: () => Promise<void>): Promise<void> {
    if (this.#isSwitching) {
      return;
    }
    this.#isSwitching = true;
    try {
      await task();
    } finally {
      this.#isSwitching = false;
    }
  }

  #getActiveCustomReadingTab():
    { readonly uri: vscode.Uri; readonly viewColumn: vscode.ViewColumn } | undefined {
    const { activeTabGroup } = vscode.window.tabGroups;
    const { activeTab } = activeTabGroup;
    if (
      activeTab?.input instanceof vscode.TabInputCustom &&
      activeTab.input.viewType === this.#readingViewType
    ) {
      return { uri: activeTab.input.uri, viewColumn: activeTabGroup.viewColumn };
    }
    return undefined;
  }

  #getActiveReadingSession(): ActiveReadingSession | undefined {
    const reusable = this.#reusablePanels.getActiveSession();
    if (reusable !== undefined) {
      return { kind: 'reusable', uri: reusable.uri, viewColumn: reusable.viewColumn };
    }
    const custom = this.#getActiveCustomReadingTab();
    if (custom !== undefined) {
      return { kind: 'custom', uri: custom.uri, viewColumn: custom.viewColumn };
    }
    return undefined;
  }

  getActiveReadingDocumentUri(): vscode.Uri | undefined {
    return this.#getActiveReadingSession()?.uri;
  }

  #isMatchingCustomReadingTab(uriKey: string, viewColumn: vscode.ViewColumn): boolean {
    const currentTab = this.#getActiveCustomReadingTab();
    return currentTab?.uri.toString() === uriKey && currentTab.viewColumn === viewColumn;
  }

  #isMatchingReusableSession(uriKey: string, viewColumn: vscode.ViewColumn): boolean {
    const session = this.#getActiveReadingSession();
    return (
      session?.kind === 'reusable' &&
      session.uri.toString() === uriKey &&
      session.viewColumn === viewColumn
    );
  }

  async openReadingView(): Promise<void> {
    if (this.#getActiveReadingSession() !== undefined) {
      return;
    }
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === 'markdown') {
      await this.switchToReading(editor);
    }
  }

  async openSourceView(): Promise<void> {
    const session = this.#getActiveReadingSession();
    if (session !== undefined) {
      await this.switchToSource(session.uri, null);
    }
  }

  async toggleActiveView(): Promise<void> {
    const session = this.#getActiveReadingSession();
    if (session !== undefined) {
      await this.switchToSource(session.uri, null);
      return;
    }
    await this.openReadingView();
  }

  async switchToReading(editor: vscode.TextEditor): Promise<void> {
    await this.#runExclusiveSwitch(async () => {
      const expectedUriKey = editor.document.uri.toString();
      const expectedViewColumn = editor.viewColumn;
      const currentEditor = vscode.window.activeTextEditor;
      if (
        currentEditor?.document.languageId !== 'markdown' ||
        currentEditor.document.uri.toString() !== expectedUriKey ||
        currentEditor.viewColumn !== expectedViewColumn ||
        this.#getActiveReadingSession() !== undefined
      ) {
        return;
      }
      const targetViewColumn =
        expectedViewColumn ?? vscode.window.tabGroups.activeTabGroup.viewColumn;
      const topLine =
        currentEditor.visibleRanges[0]?.start.line ?? currentEditor.selection.active.line;
      this.#anchorStore.setTarget(expectedUriKey, {
        anchor: { line: topLine, ratio: 0 },
        alignment: 'top',
      });
      if (isReuseReadingTabEnabled()) {
        await this.#executeShowReusableReading(currentEditor.document, targetViewColumn);
        return;
      }
      await this.#executeOpenReading(currentEditor.document.uri, expectedUriKey, targetViewColumn);
    });
  }

  async #executeShowReusableReading(
    document: vscode.TextDocument,
    viewColumn: vscode.ViewColumn,
  ): Promise<void> {
    try {
      await this.#reusablePanels.showDocument(document, viewColumn, null);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not switch to reading view: ${detail}`,
      );
    }
  }

  async #executeOpenReading(
    uri: vscode.Uri,
    uriKey: string,
    viewColumn: vscode.ViewColumn,
  ): Promise<void> {
    const isTargetTextTab = (tab: vscode.Tab): boolean => isTextTabForUri(tab, uriKey);
    const isTargetReadingTab = (tab: vscode.Tab): boolean =>
      isReadingTabForUri(tab, this.#readingViewType, uriKey);
    const oldTextMatch = findTabInGroup(findTabGroup(viewColumn), isTargetTextTab);
    try {
      await vscode.commands.executeCommand(
        OPEN_WITH_COMMAND,
        uri,
        this.#readingViewType,
        viewColumn,
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not switch to reading view: ${detail}`,
      );
      return;
    }
    const postOpenGroup = findTabGroup(viewColumn);
    if (
      postOpenGroup === undefined ||
      findTabInGroup(postOpenGroup, isTargetReadingTab) === undefined
    ) {
      return;
    }
    const closed = await closeTabIfPresent(postOpenGroup, oldTextMatch?.tab, isTargetTextTab);
    if (closed && oldTextMatch !== undefined) {
      await restoreTabPositionIfNeeded(viewColumn, oldTextMatch.index, isTargetReadingTab, (id) =>
        this.#hasCommand(id),
      );
    }
  }

  async switchToSource(uri: vscode.Uri, forceCursorLine: number | null): Promise<void> {
    await this.#runExclusiveSwitch(async () => {
      const expectedUriKey = uri.toString();
      const initialSession = this.#getActiveReadingSession();
      if (initialSession?.uri.toString() !== expectedUriKey) {
        return;
      }
      const expectedViewColumn = initialSession.viewColumn;
      if (initialSession.kind === 'reusable') {
        await this.#switchReusableToSource(
          uri,
          expectedUriKey,
          expectedViewColumn,
          forceCursorLine,
        );
        return;
      }
      if (forceCursorLine === null) {
        await this.#readingViewProvider.requestAnchorFlush(uri);
      }
      if (!this.#isMatchingCustomReadingTab(expectedUriKey, expectedViewColumn)) {
        return;
      }
      const canReopenTextEditor = await this.#hasCommand(REOPEN_TEXT_EDITOR_COMMAND);
      if (!this.#isMatchingCustomReadingTab(expectedUriKey, expectedViewColumn)) {
        return;
      }
      if (canReopenTextEditor) {
        await this.#executeReopenTextEditor(expectedUriKey, expectedViewColumn, forceCursorLine);
        return;
      }
      await this.#executeFallbackOpenSource(
        uri,
        expectedUriKey,
        expectedViewColumn,
        forceCursorLine,
      );
    });
  }

  async #switchReusableToSource(
    uri: vscode.Uri,
    uriKey: string,
    viewColumn: vscode.ViewColumn,
    forceCursorLine: number | null,
  ): Promise<void> {
    if (forceCursorLine === null) {
      await this.#reusablePanels.requestAnchorFlush(viewColumn, uri);
    }
    if (!this.#isMatchingReusableSession(uriKey, viewColumn)) {
      return;
    }
    this.#armPendingSourceRestore(uriKey, viewColumn, forceCursorLine);
    try {
      const document =
        this.#reusablePanels.getDocumentForColumn(viewColumn, uriKey) ??
        (await vscode.workspace.openTextDocument(uri));
      if (!this.#isMatchingReusableSession(uriKey, viewColumn)) {
        this.#anchorStore.clearPendingSourceRestore(uriKey);
        return;
      }
      const editor = await vscode.window.showTextDocument(document, {
        viewColumn,
        preserveFocus: false,
      });
      this.applyPendingSourceRestore(editor);
    } catch (error) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not switch back to source view: ${detail}`,
      );
      return;
    }
    if (this.#isMatchingReusableSession(uriKey, viewColumn)) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
    }
  }

  #armPendingSourceRestore(
    uriKey: string,
    viewColumn: vscode.ViewColumn,
    forceCursorLine: number | null,
  ): void {
    const target = this.#anchorStore.getTarget(uriKey) ?? {
      anchor: { line: 0, ratio: 0 },
      alignment: 'top',
    };
    this.#anchorStore.setPendingSourceRestore(uriKey, {
      target,
      forceCursorLine,
      viewColumn,
      expiresAt: Date.now() + SOURCE_RESTORE_TTL_MS,
    });
  }

  #applyIfActiveSourceEditor(uriKey: string, viewColumn: vscode.ViewColumn): boolean {
    const activeEditor = vscode.window.activeTextEditor;
    if (
      activeEditor?.document.uri.toString() === uriKey &&
      (activeEditor.viewColumn ?? null) === viewColumn
    ) {
      this.applyPendingSourceRestore(activeEditor);
      return true;
    }
    return false;
  }

  async #executeReopenTextEditor(
    uriKey: string,
    viewColumn: vscode.ViewColumn,
    forceCursorLine: number | null,
  ): Promise<void> {
    this.#armPendingSourceRestore(uriKey, viewColumn, forceCursorLine);
    try {
      await vscode.commands.executeCommand(REOPEN_TEXT_EDITOR_COMMAND);
    } catch (error) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not switch back to source view: ${detail}`,
      );
      return;
    }

    if (
      !this.#applyIfActiveSourceEditor(uriKey, viewColumn) &&
      this.#isMatchingCustomReadingTab(uriKey, viewColumn)
    ) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
    }
  }

  async #executeFallbackOpenSource(
    uri: vscode.Uri,
    uriKey: string,
    viewColumn: vscode.ViewColumn,
    forceCursorLine: number | null,
  ): Promise<void> {
    const isTargetTextTab = (tab: vscode.Tab): boolean => isTextTabForUri(tab, uriKey);
    const isTargetReadingTab = (tab: vscode.Tab): boolean =>
      isReadingTabForUri(tab, this.#readingViewType, uriKey);
    const oldReadingMatch = findTabInGroup(findTabGroup(viewColumn), isTargetReadingTab);
    this.#armPendingSourceRestore(uriKey, viewColumn, forceCursorLine);
    try {
      await vscode.commands.executeCommand(
        OPEN_WITH_COMMAND,
        uri,
        DEFAULT_TEXT_EDITOR_VIEW_ID,
        viewColumn,
      );
    } catch (error) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not switch back to source view: ${detail}`,
      );
      return;
    }

    const postOpenGroup = findTabGroup(viewColumn);
    if (
      postOpenGroup === undefined ||
      findTabInGroup(postOpenGroup, isTargetTextTab) === undefined
    ) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
      return;
    }
    this.#applyIfActiveSourceEditor(uriKey, viewColumn);
    const closed = await closeTabIfPresent(postOpenGroup, oldReadingMatch?.tab, isTargetReadingTab);
    if (closed && oldReadingMatch !== undefined) {
      await restoreTabPositionIfNeeded(viewColumn, oldReadingMatch.index, isTargetTextTab, (id) =>
        this.#hasCommand(id),
      );
    }
    this.#applyIfActiveSourceEditor(uriKey, viewColumn);
  }

  applyPendingSourceRestore(editor: vscode.TextEditor | undefined): void {
    if (editor === undefined) {
      return;
    }
    const request = this.#anchorStore.consumePendingSourceRestore(
      editor.document.uri.toString(),
      editor.viewColumn ?? null,
    );
    if (request !== undefined) {
      applyRestoreRequest(editor, request);
    }
  }

  async openMarkdownInReadingView(targetUri: vscode.Uri, headingId: string | null): Promise<void> {
    const uriKey = targetUri.toString();
    if (headingId !== null) {
      this.#anchorStore.setPendingHeading(uriKey, headingId);
    }
    if (this.#readingViewProvider.focusAndScrollIfOpen(targetUri, headingId)) {
      this.#anchorStore.consumePendingHeading(uriKey);
      return;
    }
    try {
      await vscode.commands.executeCommand(OPEN_WITH_COMMAND, targetUri, this.#readingViewType);
    } catch (error) {
      this.#anchorStore.consumePendingHeading(uriKey);
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not open "${targetUri.path}": ${detail}`,
      );
    }
  }
}
