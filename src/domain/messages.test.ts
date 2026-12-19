import { describe, expect, it } from 'vitest';
import { parseHostToWebviewMessage, parseWebviewToHostMessage } from './messages.ts';

describe('parseHostToWebviewMessage', () => {
  it('parses valid render and scrollTo messages', () => {
    const render = {
      type: 'render',
      html: '<p>hi</p>',
      isEmpty: false,
      emptyHint: 'empty',
      target: { anchor: { line: 4.9, ratio: 0.25 }, alignment: 'baseline' },
      headingId: null,
      preserveScroll: true,
    };
    expect(parseHostToWebviewMessage(render)).toEqual({
      ...render,
      target: { anchor: { line: 4, ratio: 0.25 }, alignment: 'baseline' },
    });

    const scrollTo = {
      type: 'scrollTo',
      target: null,
      headingId: 'overview',
    };
    expect(parseHostToWebviewMessage(scrollTo)).toEqual(scrollTo);

    const flushAnchor = {
      type: 'flushAnchor',
      requestId: 'req-1',
    };
    expect(parseHostToWebviewMessage(flushAnchor)).toEqual(flushAnchor);
  });

  it('rejects malformed host messages', () => {
    expect(parseHostToWebviewMessage(null)).toBeUndefined();
    expect(parseHostToWebviewMessage([])).toBeUndefined();
    expect(parseHostToWebviewMessage({ type: 'unknown' })).toBeUndefined();
    expect(
      parseHostToWebviewMessage({
        type: 'scrollTo',
        target: { anchor: { line: -1, ratio: 0 }, alignment: 'top' },
        headingId: null,
      }),
    ).toBeUndefined();
    expect(
      parseHostToWebviewMessage({
        type: 'scrollTo',
        target: { anchor: { line: 0, ratio: 1 }, alignment: 'top' },
        headingId: null,
      }),
    ).toBeUndefined();
    expect(
      parseHostToWebviewMessage({
        type: 'scrollTo',
        target: { anchor: { line: 0, ratio: 0 }, alignment: 'center' },
        headingId: null,
      }),
    ).toBeUndefined();
    expect(
      parseHostToWebviewMessage({
        type: 'render',
        html: '<p>hi</p>',
        isEmpty: 'no',
        emptyHint: '',
        target: null,
        headingId: null,
        preserveScroll: false,
      }),
    ).toBeUndefined();
    expect(parseHostToWebviewMessage({ type: 'flushAnchor', requestId: '' })).toBeUndefined();
    expect(parseHostToWebviewMessage({ type: 'flushAnchor', requestId: 42 })).toBeUndefined();
  });
});

describe('parseWebviewToHostMessage', () => {
  it('parses all valid webview message variants', () => {
    expect(parseWebviewToHostMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(
      parseWebviewToHostMessage({
        type: 'anchorChanged',
        target: { anchor: { line: 10, ratio: 0.3 }, alignment: 'baseline' },
      }),
    ).toEqual({
      type: 'anchorChanged',
      target: { anchor: { line: 10, ratio: 0.3 }, alignment: 'baseline' },
    });
    expect(
      parseWebviewToHostMessage({
        type: 'anchorFlushed',
        requestId: 'req-2',
        target: { anchor: { line: 12, ratio: 0.2 }, alignment: 'baseline' },
      }),
    ).toEqual({
      type: 'anchorFlushed',
      requestId: 'req-2',
      target: { anchor: { line: 12, ratio: 0.2 }, alignment: 'baseline' },
    });
    expect(
      parseWebviewToHostMessage({
        type: 'doubleClickBlock',
        line: 7.8,
        target: { anchor: { line: 5, ratio: 0 }, alignment: 'top' },
      }),
    ).toEqual({
      type: 'doubleClickBlock',
      line: 7,
      target: { anchor: { line: 5, ratio: 0 }, alignment: 'top' },
    });
    expect(parseWebviewToHostMessage({ type: 'openLink', href: './other.md' })).toEqual({
      type: 'openLink',
      href: './other.md',
    });
    expect(
      parseWebviewToHostMessage({ type: 'imageSize', key: 'img-1', width: 640, height: 320 }),
    ).toEqual({ type: 'imageSize', key: 'img-1', width: 640, height: 320 });
    expect(parseWebviewToHostMessage({ type: 'copyCode', text: 'const x = 1;' })).toEqual({
      type: 'copyCode',
      text: 'const x = 1;',
    });
  });

  it('rejects malformed webview messages', () => {
    expect(parseWebviewToHostMessage('ready')).toBeUndefined();
    expect(parseWebviewToHostMessage({ type: 'unknown' })).toBeUndefined();
    expect(parseWebviewToHostMessage({ type: 'openLink', href: '' })).toBeUndefined();
    expect(parseWebviewToHostMessage({ type: 'copyCode', text: 123 })).toBeUndefined();
    expect(
      parseWebviewToHostMessage({ type: 'imageSize', key: 'a', width: 0, height: 100 }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({ type: 'imageSize', key: '', width: 100, height: 100 }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'doubleClickBlock',
        line: -2,
        target: { anchor: { line: 0, ratio: 0 }, alignment: 'top' },
      }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'anchorChanged',
        target: { anchor: { line: Number.NaN, ratio: 0 }, alignment: 'top' },
      }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'anchorFlushed',
        requestId: '',
        target: { anchor: { line: 1, ratio: 0 }, alignment: 'top' },
      }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'anchorFlushed',
        requestId: 'req-3',
        target: { anchor: { line: 1, ratio: 1 }, alignment: 'top' },
      }),
    ).toBeUndefined();
  });
});
