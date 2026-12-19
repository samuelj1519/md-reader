import { describe, expect, it } from 'vitest';
import { parseHostToWebviewMessage, parseWebviewToHostMessage } from './messages.ts';

const DOC_URI = 'file:///repo/README.md';
const CTX = { generation: 1, documentUri: DOC_URI };

describe('parseHostToWebviewMessage', () => {
  it('parses valid render, scrollTo, and flushAnchor messages', () => {
    const render = {
      type: 'render',
      generation: 2,
      documentUri: DOC_URI,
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
      generation: 3,
    };
    expect(parseHostToWebviewMessage(flushAnchor)).toEqual(flushAnchor);
  });

  it('rejects malformed host messages and invalid generation/documentUri', () => {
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
        generation: 1,
        documentUri: DOC_URI,
        html: '<p>hi</p>',
        isEmpty: 'no',
        emptyHint: '',
        target: null,
        headingId: null,
        preserveScroll: false,
      }),
    ).toBeUndefined();
    for (const badGen of [0, -1, 1.5, '1', Number.NaN, undefined]) {
      expect(
        parseHostToWebviewMessage({
          type: 'render',
          generation: badGen,
          documentUri: DOC_URI,
          html: '<p>hi</p>',
          isEmpty: false,
          emptyHint: '',
          target: null,
          headingId: null,
          preserveScroll: false,
        }),
      ).toBeUndefined();
      expect(
        parseHostToWebviewMessage({
          type: 'flushAnchor',
          requestId: 'req-1',
          generation: badGen,
        }),
      ).toBeUndefined();
    }
    for (const badUri of ['', 123, null, undefined]) {
      expect(
        parseHostToWebviewMessage({
          type: 'render',
          generation: 1,
          documentUri: badUri,
          html: '<p>hi</p>',
          isEmpty: false,
          emptyHint: '',
          target: null,
          headingId: null,
          preserveScroll: false,
        }),
      ).toBeUndefined();
    }
    expect(
      parseHostToWebviewMessage({ type: 'flushAnchor', requestId: '', generation: 1 }),
    ).toBeUndefined();
    expect(
      parseHostToWebviewMessage({ type: 'flushAnchor', requestId: 42, generation: 1 }),
    ).toBeUndefined();
  });
});

describe('parseWebviewToHostMessage', () => {
  it('parses all valid webview message variants with generation and documentUri', () => {
    expect(parseWebviewToHostMessage({ type: 'ready', ...CTX })).toEqual({
      type: 'ready',
      ...CTX,
    });
    expect(parseWebviewToHostMessage({ type: 'renderAck', ...CTX })).toEqual({
      type: 'renderAck',
      ...CTX,
    });
    expect(
      parseWebviewToHostMessage({
        type: 'anchorChanged',
        ...CTX,
        target: { anchor: { line: 10, ratio: 0.3 }, alignment: 'baseline' },
      }),
    ).toEqual({
      type: 'anchorChanged',
      ...CTX,
      target: { anchor: { line: 10, ratio: 0.3 }, alignment: 'baseline' },
    });
    expect(
      parseWebviewToHostMessage({
        type: 'anchorFlushed',
        ...CTX,
        requestId: 'req-2',
        target: { anchor: { line: 12, ratio: 0.2 }, alignment: 'baseline' },
      }),
    ).toEqual({
      type: 'anchorFlushed',
      ...CTX,
      requestId: 'req-2',
      target: { anchor: { line: 12, ratio: 0.2 }, alignment: 'baseline' },
    });
    expect(
      parseWebviewToHostMessage({
        type: 'doubleClickBlock',
        ...CTX,
        line: 7.8,
        target: { anchor: { line: 5, ratio: 0 }, alignment: 'top' },
      }),
    ).toEqual({
      type: 'doubleClickBlock',
      ...CTX,
      line: 7,
      target: { anchor: { line: 5, ratio: 0 }, alignment: 'top' },
    });
    expect(parseWebviewToHostMessage({ type: 'openLink', ...CTX, href: './other.md' })).toEqual({
      type: 'openLink',
      ...CTX,
      href: './other.md',
    });
    expect(
      parseWebviewToHostMessage({
        type: 'imageSize',
        ...CTX,
        key: 'img-1',
        width: 640,
        height: 320,
      }),
    ).toEqual({ type: 'imageSize', ...CTX, key: 'img-1', width: 640, height: 320 });
    expect(parseWebviewToHostMessage({ type: 'copyCode', ...CTX, text: 'const x = 1;' })).toEqual({
      type: 'copyCode',
      ...CTX,
      text: 'const x = 1;',
    });
  });

  it('rejects malformed webview messages and missing/invalid context', () => {
    expect(parseWebviewToHostMessage('ready')).toBeUndefined();
    expect(parseWebviewToHostMessage({ type: 'unknown', ...CTX })).toBeUndefined();
    expect(parseWebviewToHostMessage({ type: 'ready' })).toBeUndefined();
    for (const badGen of [0, -1, 1.5, '1', Number.NaN, undefined]) {
      expect(
        parseWebviewToHostMessage({ type: 'ready', generation: badGen, documentUri: DOC_URI }),
      ).toBeUndefined();
      expect(
        parseWebviewToHostMessage({ type: 'renderAck', generation: badGen, documentUri: DOC_URI }),
      ).toBeUndefined();
    }
    for (const badUri of ['', null, 42, undefined]) {
      expect(
        parseWebviewToHostMessage({ type: 'ready', generation: 1, documentUri: badUri }),
      ).toBeUndefined();
    }
    expect(parseWebviewToHostMessage({ type: 'openLink', ...CTX, href: '' })).toBeUndefined();
    expect(parseWebviewToHostMessage({ type: 'copyCode', ...CTX, text: 123 })).toBeUndefined();
    expect(
      parseWebviewToHostMessage({ type: 'imageSize', ...CTX, key: 'a', width: 0, height: 100 }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({ type: 'imageSize', ...CTX, key: '', width: 100, height: 100 }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'doubleClickBlock',
        ...CTX,
        line: -2,
        target: { anchor: { line: 0, ratio: 0 }, alignment: 'top' },
      }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'anchorChanged',
        ...CTX,
        target: { anchor: { line: Number.NaN, ratio: 0 }, alignment: 'top' },
      }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'anchorFlushed',
        ...CTX,
        requestId: '',
        target: { anchor: { line: 1, ratio: 0 }, alignment: 'top' },
      }),
    ).toBeUndefined();
    expect(
      parseWebviewToHostMessage({
        type: 'anchorFlushed',
        ...CTX,
        requestId: 'req-3',
        target: { anchor: { line: 1, ratio: 1 }, alignment: 'top' },
      }),
    ).toBeUndefined();
  });
});
