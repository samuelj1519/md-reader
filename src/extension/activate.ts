import * as vscode from 'vscode';
import { AnchorStore } from './anchor-store.ts';
import { READING_VIEW_TYPE, ReadingViewProvider } from './reading-view-provider.ts';
import { ViewSwitcher } from './view-switcher.ts';

export function activate(context: vscode.ExtensionContext): void {
  const anchorStore = new AnchorStore();
  const provider = new ReadingViewProvider(context.extensionUri, anchorStore);
  const switcher = new ViewSwitcher(anchorStore, READING_VIEW_TYPE, provider);

  provider.setActions({
    onRequestSourceSwitch: (uri, forceCursorLine) => switcher.switchToSource(uri, forceCursorLine),
    onOpenMarkdownLink: (targetUri, headingId) =>
      switcher.openMarkdownInReadingView(targetUri, headingId),
  });

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(READING_VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('mdReader.toggleView', () => switcher.toggleActiveView()),
    vscode.commands.registerCommand('mdReader.openReadingView', () => switcher.openReadingView()),
    vscode.commands.registerCommand('mdReader.openSourceView', () => switcher.openSourceView()),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      switcher.applyPendingSourceRestore(editor);
    }),
  );
}

export function deactivate(): void {
  // Nothing to clean up beyond context.subscriptions.
}
