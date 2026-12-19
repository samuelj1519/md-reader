import * as vscode from 'vscode';
import { AnchorStore } from './anchor-store.ts';
import { ReadingRenderHost } from './reading-render-host.ts';
import { READING_VIEW_TYPE, ReadingViewProvider } from './reading-view-provider.ts';
import {
  REUSABLE_ACTIVE_CONTEXT_KEY,
  ReusableReadingPanelManager,
} from './reusable-reading-panel.ts';
import { ViewSwitcher } from './view-switcher.ts';

export function activate(context: vscode.ExtensionContext): void {
  const anchorStore = new AnchorStore();
  const renderHost = new ReadingRenderHost(context.extensionUri, anchorStore);
  const provider = new ReadingViewProvider(anchorStore, renderHost);
  const reusablePanels = new ReusableReadingPanelManager(anchorStore, renderHost);
  const switcher = new ViewSwitcher(anchorStore, READING_VIEW_TYPE, provider, reusablePanels);

  provider.setActions({
    onRequestSourceSwitch: (uri, forceCursorLine) => switcher.switchToSource(uri, forceCursorLine),
    onOpenMarkdownLink: (targetUri, headingId) =>
      switcher.openMarkdownInReadingView(targetUri, headingId),
  });
  reusablePanels.setActions({
    onRequestSourceSwitch: (uri, forceCursorLine) => switcher.switchToSource(uri, forceCursorLine),
  });
  void vscode.commands.executeCommand('setContext', REUSABLE_ACTIVE_CONTEXT_KEY, false);

  context.subscriptions.push(
    reusablePanels,
    vscode.window.registerCustomEditorProvider(READING_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('mdReader.toggleView', () => switcher.toggleActiveView()),
    vscode.commands.registerCommand('mdReader.openReadingView', () => switcher.openReadingView()),
    vscode.commands.registerCommand('mdReader.openSourceView', () => switcher.openSourceView()),
    vscode.commands.registerCommand('mdReader.getActiveDocumentUri', () =>
      switcher.getActiveReadingDocumentUri(),
    ),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      switcher.applyPendingSourceRestore(editor);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      renderHost.invalidateDocumentCache(document.uri);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      renderHost.clearRenderCache();
    }),
  );
}

export function deactivate(): void {
  // Nothing to clean up beyond context.subscriptions.
}
