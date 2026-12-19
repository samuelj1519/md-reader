import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

const CODE_FILE_PATTERN = /\.(?:ts|mts)$/;
const CONFIG_FILE_PATTERN =
  /(?:^|\/)(?:\.prettierrc(?:\.[^/]+)?|prettier\.config\.[^/]+|\.prettierignore|\.editorconfig|\.oxlintrc\.json|package\.json)$/;
const MAX_GIT_BUFFER = 64 * 1024 * 1024;
const MAX_BATCH_BYTES = 16 * 1024;

function runGit(cwd: string, args: readonly string[], input?: string): string {
  const result = spawnSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: MAX_GIT_BUFFER,
    ...(input === undefined ? {} : { input }),
  });
  if (result.error !== undefined) {
    process.stderr.write(`Failed to execute git: ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    const message = result.stderr.length > 0 ? result.stderr : `git ${args.join(' ')} failed.\n`;
    process.stderr.write(message);
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

function resolvePackageBin(rootDir: string, pkgName: string, binName: string): string {
  const pkgDir = join(rootDir, 'node_modules', pkgName);
  const parsed: unknown = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const bin: unknown =
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'bin') : undefined;
  const relBin: unknown =
    typeof bin === 'string'
      ? bin
      : typeof bin === 'object' && bin !== null
        ? Reflect.get(bin, binName)
        : undefined;
  if (typeof relBin !== 'string') {
    throw new Error(`Missing bin "${binName}" in package "${pkgName}".`);
  }
  return join(pkgDir, relBin);
}

function chunkByByteLength(
  items: readonly string[],
  maxBytes: number,
): readonly (readonly string[])[] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = Buffer.byteLength(item) + 1;
    if (current.length > 0 && currentBytes + itemBytes > maxBytes) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += itemBytes;
  }

  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function runToolBatched(
  cwd: string,
  executable: string,
  fixedArgs: readonly string[],
  files: readonly string[],
): number {
  let exitCode = 0;
  for (const batch of chunkByByteLength(files, MAX_BATCH_BYTES)) {
    const result = spawnSync(process.execPath, [executable, ...fixedArgs, '--', ...batch], {
      cwd,
      stdio: 'inherit',
    });
    if (result.error !== undefined) {
      process.stderr.write(`Failed to execute ${executable}: ${result.error.message}\n`);
      return 1;
    }
    const status = result.status ?? 1;
    if (status !== 0 && exitCode === 0) {
      exitCode = status;
    }
  }
  return exitCode;
}

const root = runGit(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
const stagedRaw = runGit(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
const stagedFiles = stagedRaw.split('\0').filter((filePath) => filePath.length > 0);

if (stagedFiles.length === 0) {
  process.exit(0);
}

const indexedRaw = runGit(root, ['ls-files', '-z']);
const indexedConfigs = indexedRaw
  .split('\0')
  .filter((filePath) => filePath.length > 0 && CONFIG_FILE_PATTERN.test(filePath));
const exportFiles = [...new Set([...indexedConfigs, ...stagedFiles])];

const snapshotDir = mkdtempSync(join(tmpdir(), 'ts-pre-commit-'));

try {
  symlinkSync(join(root, 'node_modules'), join(snapshotDir, 'node_modules'), 'junction');

  runGit(
    root,
    ['checkout-index', `--prefix=${snapshotDir}${sep}`, '-f', '--stdin', '-z'],
    `${exportFiles.join('\0')}\0`,
  );

  const prettierBin = resolvePackageBin(snapshotDir, 'prettier', 'prettier');
  const prettierExit = runToolBatched(
    snapshotDir,
    prettierBin,
    ['--check', '--ignore-unknown'],
    stagedFiles,
  );
  if (prettierExit !== 0) {
    process.exitCode = prettierExit;
  } else {
    const stagedCode = stagedFiles.filter((filePath) => CODE_FILE_PATTERN.test(filePath));
    if (stagedCode.length > 0) {
      const oxlintBin = resolvePackageBin(snapshotDir, 'oxlint', 'oxlint');
      const oxlintExit = runToolBatched(snapshotDir, oxlintBin, ['--deny-warnings'], stagedCode);
      if (oxlintExit !== 0) {
        process.exitCode = oxlintExit;
      }
    }
  }
} finally {
  rmSync(snapshotDir, { recursive: true, force: true });
}
