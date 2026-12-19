import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

const shared = {
  bundle: true,
  sourcemap: !production,
  minify: production,
  logLevel: 'info',
};

// Extension Host (Node, CommonJS). `vscode` is provided by the host at runtime.
const host = await esbuild.context({
  ...shared,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.cjs',
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
  target: 'node18',
});

// Webview (browser). CSS imported from main.ts is emitted as dist/webview.css.
const webview = await esbuild.context({
  ...shared,
  entryPoints: ['src/webview/main.ts'],
  outdir: 'dist',
  entryNames: 'webview',
  platform: 'browser',
  format: 'iife',
  target: 'es2020',
});

// Offline Mermaid runtime (browser). Loaded on demand only when a document uses Mermaid.
const mermaidBundle = await esbuild.context({
  bundle: true,
  sourcemap: false,
  minify: true,
  logLevel: 'info',
  entryPoints: ['src/webview/mermaid-entry.ts'],
  outfile: 'dist/mermaid.js',
  platform: 'browser',
  format: 'iife',
  target: 'es2020',
});

const copyStyles = () => {
  copyFileSync('src/webview/styles.css', 'dist/webview.css');
};

if (watch) {
  await host.watch();
  await webview.watch();
  await mermaidBundle.watch();
  copyStyles();
  console.warn('watching...');
} else {
  await host.rebuild();
  const result = await webview.rebuild();
  if (!result.outputFiles?.some((file) => file.path.endsWith('webview.css'))) {
    copyStyles();
  }
  await mermaidBundle.rebuild();
  await host.dispose();
  await webview.dispose();
  await mermaidBundle.dispose();
}
