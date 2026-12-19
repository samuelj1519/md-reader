import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Probe = {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly pkg: string;
  readonly bin: string;
  readonly args: readonly string[];
  readonly expectOutput: RegExp;
};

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

const root = process.cwd();

const depcruiseArgs = ['src', '--config', '.dependency-cruiser.cjs', '--output-type', 'err-long'];

const probes: readonly Probe[] = [
  {
    name: 'depcruise rejects domain importing Node built-in',
    files: {
      'src/domain/__guardrail_probe__.ts':
        "import { readFileSync } from 'node:fs';\nexport const leak = () => readFileSync('x');\n",
    },
    pkg: 'dependency-cruiser',
    bin: 'depcruise',
    args: depcruiseArgs,
    expectOutput: /domain-no-platform-modules/,
  },
  {
    name: 'depcruise rejects domain importing host layer',
    files: {
      'src/domain/__guardrail_probe__.ts':
        "import { READING_VIEW_TYPE } from '../extension/reading-view-provider.ts';\nexport const leaked = READING_VIEW_TYPE;\n",
    },
    pkg: 'dependency-cruiser',
    bin: 'depcruise',
    args: depcruiseArgs,
    expectOutput: /domain-depends-only-on-domain/,
  },
  {
    name: 'depcruise rejects webview importing host layer',
    files: {
      'src/webview/__guardrail_probe__.ts':
        "import { READING_VIEW_TYPE } from '../extension/reading-view-provider.ts';\nexport const leaked = READING_VIEW_TYPE;\n",
    },
    pkg: 'dependency-cruiser',
    bin: 'depcruise',
    args: depcruiseArgs,
    expectOutput: /webview-does-not-import-host-or-vscode/,
  },
  {
    name: 'depcruise rejects host importing webview layer',
    files: {
      'src/extension/__guardrail_probe__.ts': "import '../webview/main.ts';\n",
    },
    pkg: 'dependency-cruiser',
    bin: 'depcruise',
    args: depcruiseArgs,
    expectOutput: /host-does-not-import-webview/,
  },
  {
    name: 'oxlint rejects restricted global in domain',
    files: {
      'src/domain/__guardrail_probe__.ts':
        'export function bad(): string { return process.cwd(); }\n',
    },
    pkg: 'oxlint',
    bin: 'oxlint',
    args: ['--deny-warnings', 'src/domain/__guardrail_probe__.ts'],
    expectOutput: /no-restricted-globals/,
  },
];

const sandbox = mkdtempSync(join(tmpdir(), 'md-reader-guardrails-'));
const failures: string[] = [];

try {
  symlinkSync(join(root, 'node_modules'), join(sandbox, 'node_modules'), 'junction');
  for (const file of [
    'package.json',
    'tsconfig.base.json',
    'tsconfig.json',
    '.oxlintrc.json',
    '.dependency-cruiser.cjs',
  ]) {
    cpSync(join(root, file), join(sandbox, file));
  }

  for (const probe of probes) {
    const srcCopy = join(sandbox, 'src');
    rmSync(srcCopy, { recursive: true, force: true });
    cpSync(join(root, 'src'), srcCopy, { recursive: true });

    for (const [relPath, content] of Object.entries(probe.files)) {
      const target = join(sandbox, relPath);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, content);
    }

    const executable = resolvePackageBin(sandbox, probe.pkg, probe.bin);
    const result = spawnSync(process.execPath, [executable, ...probe.args], {
      cwd: sandbox,
      encoding: 'utf8',
    });
    if (result.error !== undefined) {
      failures.push(`FAIL [${probe.name}]: spawn error: ${result.error.message}`);
      continue;
    }
    const combined = `${result.stdout}\n${result.stderr}`;
    if (result.status === 0 || !probe.expectOutput.test(combined)) {
      failures.push(
        `FAIL [${probe.name}]: expected non-zero exit matching ${String(probe.expectOutput)}, got exit=${String(result.status)}`,
      );
    } else {
      process.stdout.write(`PASS [${probe.name}]\n`);
    }
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) {
    process.stderr.write(`${failure}\n`);
  }
  process.exitCode = 1;
}
