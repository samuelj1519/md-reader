const pureDomain = '^src/domain/';
const hostLayer = '^src/(extension\\.ts$|extension/)';
const webviewLayer = '^src/webview/';
const testCode = '\\.(test|test-d|spec)\\.ts$';

// Layers:
//   src/domain/    pure logic: no vscode, no Node built-ins, no host/webview imports.
//   src/extension/ VS Code host (Node). May use domain. Never imports webview code.
//   src/webview/   browser view. May use domain. Never imports vscode or host code.
module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'no-unresolved',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, pathNot: '^vscode$' },
    },
    {
      name: 'runtime-does-not-import-tests',
      severity: 'error',
      from: { pathNot: testCode },
      to: { path: testCode },
    },
    {
      name: 'domain-no-platform-modules',
      severity: 'error',
      from: { path: pureDomain },
      to: {
        dependencyTypes: ['core'],
      },
    },
    {
      name: 'domain-no-vscode',
      severity: 'error',
      from: { path: pureDomain },
      to: { path: '^vscode$' },
    },
    {
      name: 'domain-depends-only-on-domain',
      severity: 'error',
      from: { path: pureDomain },
      to: { path: '^src/', pathNot: pureDomain },
    },
    {
      name: 'host-does-not-import-webview',
      severity: 'error',
      from: { path: hostLayer },
      to: { path: webviewLayer },
    },
    {
      name: 'webview-does-not-import-host-or-vscode',
      severity: 'error',
      from: { path: webviewLayer },
      to: { path: `${hostLayer}|^vscode$|^node:` },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    parser: 'swc',
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      extensions: ['.ts', '.mts', '.js', '.mjs', '.json', '.css'],
      conditionNames: ['import', 'node', 'browser', 'default'],
    },
  },
};
