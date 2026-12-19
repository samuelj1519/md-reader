import { describe, expectTypeOf, it } from 'vitest';
import {
  blockRatioToLine,
  lineToBlockRatio,
  type Anchor,
  type LineBlock,
  type ScrollTarget,
} from './anchor.ts';
import type { HostToWebviewMessage, WebviewToHostMessage } from './messages.ts';

describe('anchor types', () => {
  it('exposes readonly anchors and numeric mappings', () => {
    expectTypeOf<Anchor>().toEqualTypeOf<{ readonly line: number; readonly ratio: number }>();
    expectTypeOf(lineToBlockRatio).returns.toBeNumber();
    expectTypeOf(blockRatioToLine).parameter(0).toEqualTypeOf<LineBlock>();
    expectTypeOf<ScrollTarget['alignment']>().toEqualTypeOf<'top' | 'baseline'>();
    expectTypeOf<HostToWebviewMessage['type']>().toEqualTypeOf<
      'render' | 'scrollTo' | 'flushAnchor'
    >();
    expectTypeOf<WebviewToHostMessage['type']>().toEqualTypeOf<
      | 'ready'
      | 'renderAck'
      | 'anchorChanged'
      | 'anchorFlushed'
      | 'doubleClickBlock'
      | 'openLink'
      | 'imageSize'
      | 'copyCode'
    >();
  });
});
