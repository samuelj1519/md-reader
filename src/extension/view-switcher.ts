import * as vscode from 'vscode';
import { baselineLineToTopLine, shouldSyncCursor } from '../domain/anchor.ts';
import type { AnchorStore, SourceRestoreRequest } from './anchor-store.ts';
import type { ReadingViewProvider } from './reading-view-provider.ts';

const REOPEN_WITH_COMMAND = 'reopenActiveEditorWith';
const REOPEN_TEXT_EDITOR_COMMAND = 'workbench.action.reopenTextEditor';
const DEFAULT_VISIBLE_LINE_COUNT = 40;
const SOURCE_RESTORE_TTL_MS = 5000;

interface ActiveReadingTab {
  readonly uri: vscode.Uri;
  readonly viewColumn: vscode.ViewColumn;
}

async function hasCommand(commandId: string): Promise<boolean> {
  const commands = await vscode.commands.getCommands(true);
  return commands.includes(commandId);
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

/** Handles in-place switching between the Markdown source editor and reading view. */
export class ViewSwitcher {
  readonly #anchorStore: AnchorStore;
  readonly #readingViewType: string;
  readonly #readingViewProvider: ReadingViewProvider;
  #isSwitching = false;

  constructor(
    anchorStore: AnchorStore,
    readingViewType: string,
    readingViewProvider: ReadingViewProvider,
  ) {
    this.#anchorStore = anchorStore;
    this.#readingViewType = readingViewType;
    this.#readingViewProvider = readingViewProvider;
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

  #getActiveReadingViewTab(): ActiveReadingTab | undefined {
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

  #isMatchingReadingTab(uriKey: string, viewColumn: vscode.ViewColumn): boolean {
    const currentTab = this.#getActiveReadingViewTab();
    return currentTab?.uri.toString() === uriKey && currentTab.viewColumn === viewColumn;
  }

  async openReadingView(): Promise<void> {
    if (this.#getActiveReadingViewTab() !== undefined) {
      return;
    }
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.languageId === 'markdown') {
      await this.switchToReading(editor);
    }
  }

  async openSourceView(): Promise<void> {
    const readingTab = this.#getActiveReadingViewTab();
    if (readingTab !== undefined) {
      await this.switchToSource(readingTab.uri, null);
    }
  }

  async toggleActiveView(): Promise<void> {
    const readingTab = this.#getActiveReadingViewTab();
    if (readingTab !== undefined) {
      await this.switchToSource(readingTab.uri, null);
      return;
    }
    await this.openReadingView();
  }

  async switchToReading(editor: vscode.TextEditor): Promise<void> {
    await this.#runExclusiveSwitch(async () => {
      const expectedUriKey = editor.document.uri.toString();
      const expectedViewColumn = editor.viewColumn;
      if (!(await hasCommand(REOPEN_WITH_COMMAND))) {
        await vscode.window.showWarningMessage(
          `MD Reader cannot switch views in place because command "${REOPEN_WITH_COMMAND}" is unavailable in this VS Code version. Run "View: Reopen Editor With..." and choose "MD Reader" instead.`,
        );
        return;
      }
      const currentEditor = vscode.window.activeTextEditor;
      if (
        currentEditor?.document.languageId !== 'markdown' ||
        currentEditor.document.uri.toString() !== expectedUriKey ||
        currentEditor.viewColumn !== expectedViewColumn ||
        this.#getActiveReadingViewTab() !== undefined
      ) {
        return;
      }
      const topLine =
        currentEditor.visibleRanges[0]?.start.line ?? currentEditor.selection.active.line;
      this.#anchorStore.setTarget(expectedUriKey, {
        anchor: { line: topLine, ratio: 0 },
        alignment: 'top',
      });
      await vscode.commands.executeCommand(REOPEN_WITH_COMMAND, this.#readingViewType);
    });
  }

  async switchToSource(uri: vscode.Uri, forceCursorLine: number | null): Promise<void> {
    await this.#runExclusiveSwitch(async () => {
      const expectedUriKey = uri.toString();
      const initialTab = this.#getActiveReadingViewTab();
      if (initialTab?.uri.toString() !== expectedUriKey) {
        return;
      }
      const expectedViewColumn = initialTab.viewColumn;
      if (!(await hasCommand(REOPEN_TEXT_EDITOR_COMMAND))) {
        await vscode.window.showWarningMessage(
          `MD Reader cannot switch back in place because command "${REOPEN_TEXT_EDITOR_COMMAND}" is unavailable in this VS Code version. Run "View: Reopen Editor With..." and choose "Text Editor" instead.`,
        );
        return;
      }
      if (forceCursorLine === null) {
        await this.#readingViewProvider.requestAnchorFlush(uri);
      }
      if (!this.#isMatchingReadingTab(expectedUriKey, expectedViewColumn)) {
        return;
      }
      await this.#executeReopenTextEditor(expectedUriKey, expectedViewColumn, forceCursorLine);
    });
  }

  async #executeReopenTextEditor(
    uriKey: string,
    viewColumn: vscode.ViewColumn,
    forceCursorLine: number | null,
  ): Promise<void> {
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

    const activeEditor = vscode.window.activeTextEditor;
    if (
      activeEditor?.document.uri.toString() === uriKey &&
      (activeEditor.viewColumn ?? null) === viewColumn
    ) {
      this.applyPendingSourceRestore(activeEditor);
    } else if (this.#isMatchingReadingTab(uriKey, viewColumn)) {
      this.#anchorStore.clearPendingSourceRestore(uriKey);
    }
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
      await vscode.commands.executeCommand('vscode.openWith', targetUri, this.#readingViewType);
    } catch (error) {
      this.#anchorStore.consumePendingHeading(uriKey);
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showWarningMessage(
        `MD Reader could not open "${targetUri.path}": ${detail}`,
      );
    }
  }
}
