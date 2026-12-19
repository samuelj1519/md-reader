import type { MdReaderMermaidRuntime, MermaidTheme } from './mermaid-types.ts';

const MAX_ERROR_MESSAGE_LENGTH = 200;
const FALLBACK_ERROR_MESSAGE = 'Failed to render Mermaid diagram.';

/** Result of rendering a single Mermaid diagram source block. */
export type MermaidBlockRenderResult =
  { readonly ok: true; readonly svg: string } | { readonly ok: false; readonly message: string };

/** Maps VS Code body theme classes to a Mermaid theme (`high-contrast-light` wins over HC). */
export function resolveMermaidTheme(classNames: Iterable<string>): MermaidTheme {
  const classes = new Set(classNames);
  if (classes.has('vscode-high-contrast-light') || classes.has('vscode-light')) {
    return 'default';
  }
  return 'dark';
}

/** Extracts a concise, single-line error message suitable for inline diagram fallback UI. */
export function formatMermaidErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine === undefined) {
    return FALLBACK_ERROR_MESSAGE;
  }
  if (firstLine.length <= MAX_ERROR_MESSAGE_LENGTH) {
    return firstLine;
  }
  return `${firstLine.slice(0, MAX_ERROR_MESSAGE_LENGTH - 3)}...`;
}

/** Minimal host environment needed to defer Mermaid script loading past `window.load`. */
export interface WindowLoadEnvironment {
  readonly readyState: string;
  readonly addLoadListener: (listener: () => void) => void;
  readonly scheduleNext: (callback: () => void) => void;
}

/**
 * Resolves only after the document has completed its initial `load` event,
 * yielding once via `scheduleNext` so initial paint is not blocked.
 */
export function waitForWindowLoad(env: WindowLoadEnvironment): Promise<void> {
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      env.scheduleNext(resolve);
    };
    if (env.readyState === 'complete') {
      finish();
      return;
    }
    env.addLoadListener(finish);
  });
}

/** Renders a single Mermaid block safely, converting empty input or thrown errors to fallbacks. */
export async function renderMermaidSource(
  runtime: MdReaderMermaidRuntime,
  id: string,
  source: string,
  theme: MermaidTheme,
): Promise<MermaidBlockRenderResult> {
  if (source.trim().length === 0) {
    return { ok: false, message: 'Mermaid diagram is empty.' };
  }
  try {
    const output = await runtime.renderDiagram(id, source, theme);
    return { ok: true, svg: output.svg };
  } catch (error) {
    return { ok: false, message: formatMermaidErrorMessage(error) };
  }
}
