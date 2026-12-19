import { describe, expect, it, vi } from 'vitest';
import {
  formatMermaidErrorMessage,
  renderMermaidSource,
  resolveMermaidTheme,
  waitForWindowLoad,
} from './mermaid-logic.ts';
import type { MdReaderMermaidRuntime } from './mermaid-types.ts';

describe('resolveMermaidTheme', () => {
  it('maps VS Code dark and high-contrast themes to dark', () => {
    expect(resolveMermaidTheme(['vscode-dark'])).toBe('dark');
    expect(resolveMermaidTheme(['vscode-high-contrast'])).toBe('dark');
    expect(resolveMermaidTheme([])).toBe('dark');
  });

  it('maps VS Code light and high-contrast-light themes to default', () => {
    expect(resolveMermaidTheme(['vscode-light'])).toBe('default');
    expect(resolveMermaidTheme(['vscode-high-contrast-light'])).toBe('default');
    expect(resolveMermaidTheme(['vscode-high-contrast', 'vscode-high-contrast-light'])).toBe(
      'default',
    );
  });
});

describe('formatMermaidErrorMessage', () => {
  it('extracts the first non-empty line, truncates long text, and handles non-errors', () => {
    expect(formatMermaidErrorMessage(new Error('\n  Parse error at line 2\nmore details'))).toBe(
      'Parse error at line 2',
    );
    expect(formatMermaidErrorMessage('bad syntax')).toBe('bad syntax');
    expect(formatMermaidErrorMessage(null)).toBe('Failed to render Mermaid diagram.');
    expect(formatMermaidErrorMessage('   \n  ')).toBe('Failed to render Mermaid diagram.');

    const long = 'x'.repeat(250);
    const formatted = formatMermaidErrorMessage(new Error(long));
    expect(formatted.length).toBe(200);
    expect(formatted.endsWith('...')).toBe(true);
  });
});

describe('waitForWindowLoad', () => {
  it('waits for load event and scheduled tick when readyState is not complete', async () => {
    let loadListener: (() => void) | undefined;
    let scheduledCallback: (() => void) | undefined;
    let resolved = false;

    const promise = waitForWindowLoad({
      readyState: 'loading',
      addLoadListener: (listener) => {
        loadListener = listener;
      },
      scheduleNext: (callback) => {
        scheduledCallback = callback;
      },
    }).then(() => {
      resolved = true;
    });

    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(scheduledCallback).toBeUndefined();
    expect(loadListener).toBeDefined();

    loadListener?.();
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(scheduledCallback).toBeDefined();

    scheduledCallback?.();
    await promise;
    expect(resolved).toBe(true);
  });

  it('skips load listener and yields via scheduleNext when readyState is complete', async () => {
    const addLoadListener = vi.fn();
    let scheduledCallback: (() => void) | undefined;
    let resolved = false;

    const promise = waitForWindowLoad({
      readyState: 'complete',
      addLoadListener,
      scheduleNext: (callback) => {
        scheduledCallback = callback;
      },
    }).then(() => {
      resolved = true;
    });

    expect(addLoadListener).not.toHaveBeenCalled();
    expect(scheduledCallback).toBeDefined();
    expect(resolved).toBe(false);

    scheduledCallback?.();
    await promise;
    expect(resolved).toBe(true);
  });
});

describe('renderMermaidSource', () => {
  it('renders valid diagrams and degrades failing or empty blocks without affecting siblings', async () => {
    const runtime: MdReaderMermaidRuntime = {
      renderDiagram: vi.fn(async (_id: string, source: string) => {
        if (source.includes('INVALID')) {
          throw new Error('Syntax error near INVALID\nline 2');
        }
        return { svg: `<svg>${source}</svg>` };
      }),
    };

    const bad = await renderMermaidSource(runtime, 'm-1', 'flowchart TD\nINVALID', 'dark');
    const empty = await renderMermaidSource(runtime, 'm-2', '   \n', 'dark');
    const good = await renderMermaidSource(runtime, 'm-3', 'flowchart TD\nA-->B', 'default');

    expect(bad).toEqual({ ok: false, message: 'Syntax error near INVALID' });
    expect(empty).toEqual({ ok: false, message: 'Mermaid diagram is empty.' });
    expect(good).toEqual({ ok: true, svg: '<svg>flowchart TD\nA-->B</svg>' });
  });
});
