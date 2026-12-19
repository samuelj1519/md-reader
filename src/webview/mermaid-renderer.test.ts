import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMermaidController } from './mermaid-renderer.ts';
import { MERMAID_READY_EVENT, type MdReaderMermaidRuntime } from './mermaid-types.ts';

type Listener = () => void;

class FakeClassList {
  readonly #items = new Set<string>();

  add(...names: string[]): void {
    for (const name of names) {
      this.#items.add(name);
    }
  }

  remove(...names: string[]): void {
    for (const name of names) {
      this.#items.delete(name);
    }
  }

  contains(name: string): boolean {
    return this.#items.has(name);
  }

  [Symbol.iterator](): IterableIterator<string> {
    return this.#items.values();
  }
}

class FakeElement {
  readonly tagName: string;
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly isConnected = true;
  readonly #listeners = new Map<
    string,
    { readonly listener: Listener; readonly once: boolean }[]
  >();
  className = '';
  textContent: string | null = null;
  nonce = '';
  src = '';
  async = false;
  parent: FakeElement | undefined;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  remove(): void {
    if (this.parent === undefined) {
      return;
    }
    const index = this.parent.children.indexOf(this);
    if (index >= 0) {
      this.parent.children.splice(index, 1);
    }
    this.parent = undefined;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parent = undefined;
    }
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, listener: Listener, options?: { readonly once?: boolean }): void {
    const entries = this.#listeners.get(type) ?? [];
    entries.push({ listener, once: options?.once === true });
    this.#listeners.set(type, entries);
  }

  removeEventListener(type: string, listener: Listener): void {
    const entries = this.#listeners.get(type);
    if (entries === undefined) {
      return;
    }
    this.#listeners.set(
      type,
      entries.filter((entry) => entry.listener !== listener),
    );
  }

  dispatchEvent(type: string): void {
    const entries = [...(this.#listeners.get(type) ?? [])];
    for (const entry of entries) {
      if (entry.once) {
        this.removeEventListener(type, entry.listener);
      }
      entry.listener();
    }
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'code') {
      for (const child of this.children) {
        if (child.tagName.toLowerCase() === 'code') {
          return child;
        }
        const nested = child.querySelector(selector);
        if (nested !== null) {
          return nested;
        }
      }
      return null;
    }
    if (selector === 'script[data-md-mermaid-runtime]') {
      return (
        this.children.find(
          (child) =>
            child.tagName.toLowerCase() === 'script' &&
            child.dataset['mdMermaidRuntime'] !== undefined,
        ) ?? null
      );
    }
    if (selector === 'parsererror') {
      return null;
    }
    return null;
  }

  querySelectorAll(selector: string): readonly FakeElement[] {
    if (selector === '.md-mermaid') {
      return this.children.filter((child) => child.classList.contains('md-mermaid'));
    }
    return [];
  }

  setAttribute(_name: string, _value: string): void {
    // No-op for fake SVG style elements.
  }
}

class FakeMutationObserver {
  observe(_target: FakeElement, _options?: MutationObserverInit): void {
    // No-op in unit tests.
  }

  disconnect(): void {
    // No-op in unit tests.
  }
}

class FakeDOMParser {
  parseFromString(
    _markup: string,
    _type: string,
  ): {
    readonly documentElement: FakeElement;
    readonly querySelector: (selector: string) => FakeElement | null;
    readonly querySelectorAll: (selector: string) => readonly FakeElement[];
  } {
    const svg = new FakeElement('svg');
    return {
      documentElement: svg,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }
}

interface SetupFakeDomOptions {
  readonly readyState?: DocumentReadyState;
  readonly useRaf?: boolean;
  readonly includeMermaidBlock?: boolean;
}

function setupFakeDom(options: SetupFakeDomOptions = {}) {
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  body.classList.add('vscode-dark');
  const root = new FakeElement('div');
  root.dataset['mermaidSrc'] = 'vscode-webview://test/mermaid.js';
  body.append(root);

  const container = new FakeElement('div');
  if (options.includeMermaidBlock !== false) {
    container.classList.add('md-mermaid');
    const pre = new FakeElement('pre');
    const code = new FakeElement('code');
    code.textContent = 'flowchart TD\nA-->B';
    pre.append(code);
    container.append(pre);
    root.append(container);
  }

  const windowListeners = new Map<
    string,
    { readonly listener: Listener; readonly once: boolean }[]
  >();
  const rafQueue: (() => void)[] = [];
  const fakeWindow: {
    __mdReaderMermaid?: MdReaderMermaidRuntime;
    requestAnimationFrame?: (callback: () => void) => number;
    addEventListener: (
      type: string,
      listener: Listener,
      options?: { readonly once?: boolean },
    ) => void;
    removeEventListener: (type: string, listener: Listener) => void;
    dispatchEvent: (type: string) => void;
    listenerCount: (type: string) => number;
  } = {
    addEventListener(type, listener, listenerOptions) {
      const list = windowListeners.get(type) ?? [];
      list.push({ listener, once: listenerOptions?.once === true });
      windowListeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = windowListeners.get(type);
      if (list === undefined) {
        return;
      }
      windowListeners.set(
        type,
        list.filter((item) => item.listener !== listener),
      );
    },
    dispatchEvent(type) {
      const list = [...(windowListeners.get(type) ?? [])];
      for (const entry of list) {
        if (entry.once) {
          this.removeEventListener(type, entry.listener);
        }
        entry.listener();
      }
    },
    listenerCount(type) {
      return (windowListeners.get(type) ?? []).length;
    },
  };
  if (options.useRaf === true) {
    fakeWindow.requestAnimationFrame = (callback) => {
      rafQueue.push(callback);
      return rafQueue.length;
    };
  }

  const fakeDocument = {
    head,
    body,
    readyState: options.readyState ?? 'complete',
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeElement(tag),
    querySelector: (selector: string) => head.querySelector(selector),
    importNode: (node: FakeElement, _deep: boolean) => node,
  };

  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('MutationObserver', FakeMutationObserver);
  vi.stubGlobal('DOMParser', FakeDOMParser);

  const flushRaf = (): void => {
    const callbacks = rafQueue.splice(0);
    for (const callback of callbacks) {
      callback();
    }
  };

  return { head, root, container, fakeWindow, flushRaf };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('createMermaidController runtime loading retry', () => {
  it('removes the failed script on error and retries with a new script element', async () => {
    const { head, root, container, fakeWindow } = setupFakeDom();
    const onAfterRender = vi.fn();
    const controller = createMermaidController(root as unknown as HTMLElement, {
      nonce: 'nonce-1',
      onAfterRender,
    });

    const firstRender = controller.renderBlocks();
    await flushMicrotasks();
    const firstScript = head.querySelector('script[data-md-mermaid-runtime]');
    expect(firstScript).not.toBeNull();
    expect(firstScript?.nonce).toBe('nonce-1');

    firstScript?.dispatchEvent('error');
    await firstRender;

    expect(head.children).toHaveLength(0);
    expect(container.classList.contains('md-mermaid-failed')).toBe(true);
    expect(container.children[0]?.textContent).toContain('Failed to load offline Mermaid runtime.');

    const secondRender = controller.renderBlocks();
    await flushMicrotasks();
    const secondScript = head.querySelector('script[data-md-mermaid-runtime]');
    expect(secondScript).not.toBeNull();
    expect(secondScript).not.toBe(firstScript);

    fakeWindow.__mdReaderMermaid = {
      renderDiagram: vi.fn(async () => ({ svg: '<svg></svg>' })),
    };
    secondScript?.dispatchEvent('load');
    await secondRender;

    expect(container.classList.contains('md-mermaid-rendered')).toBe(true);
    expect(container.classList.contains('md-mermaid-failed')).toBe(false);
    expect(onAfterRender).toHaveBeenCalledTimes(2);
  });

  it('removes the script when load completes without registering an API and retries successfully', async () => {
    const { head, root, container, fakeWindow } = setupFakeDom();
    const onAfterRender = vi.fn();
    const controller = createMermaidController(root as unknown as HTMLElement, {
      nonce: 'nonce-2',
      onAfterRender,
    });

    const firstRender = controller.renderBlocks();
    await flushMicrotasks();
    const firstScript = head.querySelector('script[data-md-mermaid-runtime]');
    expect(firstScript).not.toBeNull();

    firstScript?.dispatchEvent('load');
    await firstRender;

    expect(head.children).toHaveLength(0);
    expect(container.classList.contains('md-mermaid-failed')).toBe(true);
    expect(container.children[0]?.textContent).toContain(
      'Mermaid runtime loaded without registering an API.',
    );

    const secondRender = controller.renderBlocks();
    await flushMicrotasks();
    const secondScript = head.querySelector('script[data-md-mermaid-runtime]');
    expect(secondScript).not.toBeNull();
    expect(secondScript).not.toBe(firstScript);

    fakeWindow.__mdReaderMermaid = {
      renderDiagram: vi.fn(async () => ({ svg: '<svg></svg>' })),
    };
    fakeWindow.dispatchEvent(MERMAID_READY_EVENT);
    await secondRender;

    expect(container.classList.contains('md-mermaid-rendered')).toBe(true);
    expect(container.classList.contains('md-mermaid-failed')).toBe(false);
    expect(onAfterRender).toHaveBeenCalledTimes(2);
  });
});

describe('createMermaidController deferred window.load scheduling', () => {
  it('waits for window load and animation frame before injecting mermaid.js', async () => {
    const { head, root, container, fakeWindow, flushRaf } = setupFakeDom({
      readyState: 'loading',
      useRaf: true,
    });
    const onAfterRender = vi.fn();
    const controller = createMermaidController(root as unknown as HTMLElement, {
      nonce: 'nonce-load',
      onAfterRender,
    });

    const renderPromise = controller.renderBlocks();
    await Promise.resolve();
    expect(head.querySelector('script[data-md-mermaid-runtime]')).toBeNull();

    fakeWindow.dispatchEvent('load');
    await Promise.resolve();
    expect(head.querySelector('script[data-md-mermaid-runtime]')).toBeNull();

    flushRaf();
    await Promise.resolve();
    const script = head.querySelector('script[data-md-mermaid-runtime]');
    expect(script).not.toBeNull();
    expect(script?.nonce).toBe('nonce-load');

    fakeWindow.__mdReaderMermaid = {
      renderDiagram: vi.fn(async () => ({ svg: '<svg></svg>' })),
    };
    script?.dispatchEvent('load');
    await renderPromise;

    expect(container.classList.contains('md-mermaid-rendered')).toBe(true);
    expect(onAfterRender).toHaveBeenCalledTimes(1);
  });

  it('does not attach a load listener or inject script when no mermaid blocks exist', async () => {
    const { head, root, fakeWindow } = setupFakeDom({
      readyState: 'loading',
      includeMermaidBlock: false,
    });
    const controller = createMermaidController(root as unknown as HTMLElement, {
      nonce: 'nonce-none',
      onAfterRender: vi.fn(),
    });

    await controller.renderBlocks();
    expect(fakeWindow.listenerCount('load')).toBe(0);
    expect(head.children).toHaveLength(0);
  });

  it('cancels pending mermaid injection if blocks are removed before window load completes', async () => {
    const { head, root, fakeWindow, flushRaf } = setupFakeDom({
      readyState: 'loading',
      useRaf: true,
    });
    const controller = createMermaidController(root as unknown as HTMLElement, {
      nonce: 'nonce-cancel',
      onAfterRender: vi.fn(),
    });

    const firstRender = controller.renderBlocks();
    root.replaceChildren();
    await controller.renderBlocks();

    fakeWindow.dispatchEvent('load');
    flushRaf();
    await firstRender;

    expect(head.querySelector('script[data-md-mermaid-runtime]')).toBeNull();
  });
});
