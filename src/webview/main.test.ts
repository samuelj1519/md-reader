import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebviewToHostMessage } from '../domain/messages.ts';

vi.mock('./styles.css', () => ({}));

type AnyListener = (event: unknown) => void;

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

  toggle(name: string, force?: boolean): boolean {
    if (force === true) {
      this.#items.add(name);
      return true;
    }
    if (force === false) {
      this.#items.delete(name);
      return false;
    }
    if (this.#items.has(name)) {
      this.#items.delete(name);
      return false;
    }
    this.#items.add(name);
    return true;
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
  readonly id: string;
  readonly dataset: Record<string, string>;
  readonly classList = new FakeClassList();
  readonly #top: number;
  readonly #height: number;
  readonly #listeners = new Map<string, AnyListener[]>();
  readonly #scrollYGetter: () => number;
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly children: FakeElement[] = [];

  constructor(
    tagName: string,
    options: {
      readonly id?: string;
      readonly dataset?: Record<string, string>;
      readonly top?: number;
      readonly height?: number;
      readonly scrollY?: () => number;
      readonly complete?: boolean;
      readonly naturalWidth?: number;
      readonly naturalHeight?: number;
    } = {},
  ) {
    this.tagName = tagName;
    this.id = options.id ?? '';
    this.dataset = options.dataset ?? {};
    this.#top = options.top ?? 0;
    this.#height = options.height ?? 40;
    this.#scrollYGetter = options.scrollY ?? (() => 0);
    this.complete = options.complete ?? false;
    this.naturalWidth = options.naturalWidth ?? 0;
    this.naturalHeight = options.naturalHeight ?? 0;
  }

  getBoundingClientRect(): { top: number; bottom: number; height: number } {
    const scrollY = this.#scrollYGetter();
    const top = this.#top - scrollY;
    return { top, bottom: top + this.#height, height: this.#height };
  }

  querySelector(): null {
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[data-line]') {
      return this.children.filter((child) => child.dataset['line'] !== undefined);
    }
    if (selector === 'img') {
      return this.children.filter((child) => child.tagName === 'IMG');
    }
    if (selector === '.md-mermaid') {
      return [];
    }
    return [];
  }

  addEventListener(type: string, listener: AnyListener): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(listener);
    this.#listeners.set(type, list);
  }
}

describe('webview main render transition', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('resets previous heading lock before attaching already-loaded images on document switch', async () => {
    const posted: WebviewToHostMessage[] = [];
    const windowListeners = new Map<string, AnyListener[]>();
    let currentScrollY = 0;
    const getScrollY = () => currentScrollY;

    const docAHeading = new FakeElement('H1', {
      id: 'intro',
      dataset: { line: '0', lineEnd: '1' },
      top: 0,
      height: 40,
      scrollY: getScrollY,
    });
    const docBHeading = new FakeElement('H1', {
      id: 'intro',
      dataset: { line: '0', lineEnd: '1' },
      top: 0,
      height: 40,
      scrollY: getScrollY,
    });
    const docBParagraph = new FakeElement('P', {
      dataset: { line: '10', lineEnd: '11' },
      top: 600,
      height: 40,
      scrollY: getScrollY,
    });
    const docBLoadedImage = new FakeElement('IMG', {
      dataset: { imageKey: 'file:///ws/img.png' },
      top: 120,
      height: 100,
      scrollY: getScrollY,
      complete: true,
      naturalWidth: 200,
      naturalHeight: 100,
    });

    const root = new FakeElement('MAIN', {
      id: 'md-reader-root',
      dataset: {
        generation: '1',
        documentUri: 'file:///ws/a.md',
        initialHeading: 'intro',
      },
      scrollY: getScrollY,
    });
    root.children.push(docAHeading);

    let htmlValue = '';
    Object.defineProperty(root, 'innerHTML', {
      get: () => htmlValue,
      set: (value: string) => {
        htmlValue = value;
        if (value.includes('doc-b')) {
          root.children.length = 0;
          root.children.push(docBHeading, docBLoadedImage, docBParagraph);
        }
      },
    });

    const fakeWindow = {
      get scrollY() {
        return currentScrollY;
      },
      innerHeight: 800,
      scrollTo: ({ top }: { readonly top: number }) => {
        currentScrollY = Math.max(0, top);
      },
      requestAnimationFrame: () => 0,
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      addEventListener: (type: string, listener: AnyListener) => {
        const list = windowListeners.get(type) ?? [];
        list.push(listener);
        windowListeners.set(type, list);
      },
    };

    const fakeDocument = {
      currentScript: null,
      readyState: 'complete',
      visibilityState: 'visible',
      body: { classList: new FakeClassList() },
      querySelector: (selector: string) => (selector === '#md-reader-root' ? root : null),
      getElementById: (id: string) => root.children.find((child) => child.id === id) ?? null,
      addEventListener: () => undefined,
    };

    class FakeMutationObserver {
      observe(): void {
        // no-op for unit test
      }
      disconnect(): void {
        // no-op for unit test
      }
    }

    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('MutationObserver', FakeMutationObserver);
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('acquireVsCodeApi', () => ({
      postMessage: (message: WebviewToHostMessage) => {
        posted.push(message);
      },
    }));

    await import('./main.ts');

    // Initial Doc A locks heading "intro" at y=0 and reports anchorChanged at line 0.
    expect(currentScrollY).toBe(0);
    posted.length = 0;

    // Switch to Doc B which also has #intro at top=0, target line 10 at top=600, and an already-loaded image.
    const messageListeners = windowListeners.get('message') ?? [];
    for (const listener of messageListeners) {
      listener({
        data: {
          type: 'render',
          generation: 2,
          documentUri: 'file:///ws/b.md',
          html: '<div class="doc-b"></div>',
          isEmpty: false,
          emptyHint: 'empty',
          target: { anchor: { line: 10, ratio: 0 }, alignment: 'top' },
          headingId: null,
          preserveScroll: false,
        },
      });
    }

    expect(posted.some((msg) => msg.type === 'renderAck' && msg.generation === 2)).toBe(true);
    expect(
      posted.some(
        (msg) =>
          msg.type === 'imageSize' && msg.generation === 2 && msg.documentUri === 'file:///ws/b.md',
      ),
    ).toBe(true);
    expect(currentScrollY).toBe(600);
    expect(
      posted.some(
        (msg) =>
          msg.type === 'anchorChanged' &&
          msg.documentUri === 'file:///ws/b.md' &&
          msg.target.anchor.line === 0,
      ),
    ).toBe(false);

    // Flush returns Doc B's target line 10 (not #intro line 0).
    for (const listener of messageListeners) {
      listener({
        data: {
          type: 'flushAnchor',
          requestId: 'flush-2-1',
          generation: 2,
        },
      });
    }
    const flushed = posted.find((msg) => msg.type === 'anchorFlushed');
    expect(flushed).toEqual({
      type: 'anchorFlushed',
      generation: 2,
      documentUri: 'file:///ws/b.md',
      requestId: 'flush-2-1',
      target: { anchor: { line: 10, ratio: 0 }, alignment: 'top' },
    });
  });
});
