import {
  formatMermaidErrorMessage,
  renderMermaidSource,
  resolveMermaidTheme,
  waitForWindowLoad,
  type WindowLoadEnvironment,
} from './mermaid-logic.ts';
import {
  MERMAID_READY_EVENT,
  type MdReaderMermaidRuntime,
  type MermaidTheme,
} from './mermaid-types.ts';

const MERMAID_SCRIPT_SELECTOR = 'script[data-md-mermaid-runtime]';

/** Options for the webview Mermaid diagram controller. */
export interface MermaidControllerOptions {
  readonly nonce: string;
  readonly onAfterRender: () => void;
}

/** Controls on-demand loading, rendering, error fallback, and theme re-rendering for Mermaid. */
export interface MermaidController {
  readonly renderBlocks: () => Promise<void>;
}

function getOrCreateMermaidScript(mermaidSrc: string, nonce: string): HTMLScriptElement {
  const existing = document.querySelector<HTMLScriptElement>(MERMAID_SCRIPT_SELECTOR);
  if (existing !== null) {
    return existing;
  }
  if (mermaidSrc.length === 0) {
    throw new Error('Mermaid runtime URL is unavailable.');
  }
  const script = document.createElement('script');
  if (nonce.length > 0) {
    script.nonce = nonce;
  }
  script.src = mermaidSrc;
  script.async = true;
  script.dataset['mdMermaidRuntime'] = '1';
  document.head.append(script);
  return script;
}

function waitForMermaidRuntime(mermaidSrc: string, nonce: string): Promise<MdReaderMermaidRuntime> {
  if (window.__mdReaderMermaid !== undefined) {
    return Promise.resolve(window.__mdReaderMermaid);
  }
  return new Promise<MdReaderMermaidRuntime>((resolve, reject) => {
    let script: HTMLScriptElement;
    try {
      script = getOrCreateMermaidScript(mermaidSrc, nonce);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    const cleanup = (): void => {
      window.removeEventListener(MERMAID_READY_EVENT, onReady);
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
    };

    const onReady = (): void => {
      const runtime = window.__mdReaderMermaid;
      if (runtime !== undefined) {
        cleanup();
        resolve(runtime);
      }
    };

    const onLoad = (): void => {
      const runtime = window.__mdReaderMermaid;
      cleanup();
      if (runtime !== undefined) {
        resolve(runtime);
        return;
      }
      script.remove();
      reject(new Error('Mermaid runtime loaded without registering an API.'));
    };

    const onError = (): void => {
      cleanup();
      script.remove();
      reject(new Error('Failed to load offline Mermaid runtime.'));
    };

    window.addEventListener(MERMAID_READY_EVENT, onReady);
    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });

    if (window.__mdReaderMermaid !== undefined) {
      onReady();
    }
  });
}

function mountSvg(container: HTMLElement, svg: string, nonce: string): boolean {
  const parser = new DOMParser();
  const svgDoc = parser.parseFromString(svg, 'image/svg+xml');
  if (svgDoc.querySelector('parsererror') !== null) {
    return false;
  }
  const svgEl = svgDoc.documentElement;
  if (svgEl.tagName.toLowerCase() !== 'svg') {
    return false;
  }
  if (nonce.length > 0) {
    for (const styleEl of svgDoc.querySelectorAll('style')) {
      styleEl.setAttribute('nonce', nonce);
    }
  }
  const imported = document.importNode(svgEl, true);
  container.replaceChildren(imported);
  container.classList.add('md-mermaid-rendered');
  container.classList.remove('md-mermaid-failed');
  return true;
}

function mountError(container: HTMLElement, source: string, message: string): void {
  const banner = document.createElement('div');
  banner.className = 'md-mermaid-error';
  banner.textContent = `Mermaid render error: ${message}`;

  const pre = document.createElement('pre');
  pre.className = 'md-mermaid-source';
  const code = document.createElement('code');
  code.textContent = source;
  pre.append(code);

  container.replaceChildren(banner, pre);
  container.classList.add('md-mermaid-failed');
  container.classList.remove('md-mermaid-rendered');
}

function collectMermaidSources(
  containers: NodeListOf<HTMLElement>,
  sourceByElement: WeakMap<HTMLElement, string>,
): readonly { readonly element: HTMLElement; readonly source: string }[] {
  const entries: { readonly element: HTMLElement; readonly source: string }[] = [];
  for (const element of containers) {
    let source = sourceByElement.get(element);
    if (source === undefined) {
      source = element.querySelector('code')?.textContent ?? '';
      sourceByElement.set(element, source);
    }
    entries.push({ element, source });
  }
  return entries;
}

function scheduleAfterLoad(callback: () => void): void {
  if (document.visibilityState !== 'hidden' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      callback();
    });
    return;
  }
  queueMicrotask(callback);
}

function createWindowLoadEnvironment(): WindowLoadEnvironment {
  return {
    readyState: document.readyState,
    addLoadListener: (listener) => {
      window.addEventListener('load', listener, { once: true });
    },
    scheduleNext: scheduleAfterLoad,
  };
}

/** Creates a controller that renders `.md-mermaid` blocks on demand and tracks VS Code theme changes. */
export function createMermaidController(
  root: HTMLElement,
  options: MermaidControllerOptions,
): MermaidController {
  const mermaidSrc = root.dataset['mermaidSrc'] ?? '';
  const sourceByElement = new WeakMap<HTMLElement, string>();
  let windowLoadPromise: Promise<void> | undefined;
  let runtimePromise: Promise<MdReaderMermaidRuntime> | undefined;
  let renderGeneration = 0;
  let diagramCounter = 0;
  let currentTheme: MermaidTheme = resolveMermaidTheme(document.body.classList);

  const ensureWindowLoaded = (): Promise<void> => {
    windowLoadPromise ??= waitForWindowLoad(createWindowLoadEnvironment());
    return windowLoadPromise;
  };

  const loadRuntime = async (): Promise<MdReaderMermaidRuntime> => {
    if (window.__mdReaderMermaid !== undefined) {
      return window.__mdReaderMermaid;
    }
    runtimePromise ??= waitForMermaidRuntime(mermaidSrc, options.nonce);
    const pending = runtimePromise;
    try {
      return await pending;
    } catch (error) {
      if (runtimePromise === pending) {
        runtimePromise = undefined;
      }
      throw error;
    }
  };

  const mountEntriesError = (
    entries: readonly { readonly element: HTMLElement; readonly source: string }[],
    error: unknown,
  ): void => {
    const message = formatMermaidErrorMessage(error);
    for (const entry of entries) {
      if (entry.element.isConnected) {
        mountError(entry.element, entry.source, message);
      }
    }
    options.onAfterRender();
  };

  const renderEntry = async (
    runtime: MdReaderMermaidRuntime,
    entry: { readonly element: HTMLElement; readonly source: string },
    theme: MermaidTheme,
    generation: number,
  ): Promise<boolean> => {
    if (generation !== renderGeneration) {
      return false;
    }
    if (!entry.element.isConnected) {
      return true;
    }
    diagramCounter += 1;
    const id = `md-mermaid-${String(diagramCounter)}`;
    const result = await renderMermaidSource(runtime, id, entry.source, theme);
    if (generation !== renderGeneration || !entry.element.isConnected) {
      return false;
    }
    if (result.ok && mountSvg(entry.element, result.svg, options.nonce)) {
      options.onAfterRender();
      return true;
    }
    const message = result.ok ? 'Generated SVG could not be parsed.' : result.message;
    mountError(entry.element, entry.source, message);
    options.onAfterRender();
    return true;
  };

  const renderBlocks = async (): Promise<void> => {
    renderGeneration += 1;
    const generation = renderGeneration;
    const containers = root.querySelectorAll<HTMLElement>('.md-mermaid');
    if (containers.length === 0) {
      return;
    }
    const theme = resolveMermaidTheme(document.body.classList);
    currentTheme = theme;
    const entries = collectMermaidSources(containers, sourceByElement);

    await ensureWindowLoaded();
    if (generation !== renderGeneration) {
      return;
    }

    let runtime: MdReaderMermaidRuntime;
    try {
      runtime = await loadRuntime();
    } catch (error) {
      if (generation === renderGeneration) {
        mountEntriesError(entries, error);
      }
      return;
    }

    for (const entry of entries) {
      if (!(await renderEntry(runtime, entry, theme, generation))) {
        return;
      }
    }
  };

  const observer = new MutationObserver(() => {
    const nextTheme = resolveMermaidTheme(document.body.classList);
    if (nextTheme !== currentTheme) {
      currentTheme = nextTheme;
      void renderBlocks();
    }
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  return { renderBlocks };
}
