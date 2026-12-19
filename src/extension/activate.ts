import * as vscode from 'vscode';
import { READING_VIEW_TYPE, ReadingViewProvider } from './reading-view-provider.ts';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      READING_VIEW_TYPE,
      new ReadingViewProvider(context.extensionUri),
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      },
    ),
    // Scaffold placeholder: V1 replaces this with the in-place view switch.
    vscode.commands.registerCommand('mdReader.toggleView', async () => {
      await vscode.window.showInformationMessage('MD Reader: reading view is not implemented yet.');
    }),
  );
}

export function deactivate(): void {
  // Nothing to clean up beyond context.subscriptions.
}
