import { describe, expectTypeOf, it } from 'vitest';
import { blockRatioToLine, lineToBlockRatio, type Anchor, type LineBlock } from './anchor.ts';

describe('anchor types', () => {
  it('exposes readonly anchors and numeric mappings', () => {
    expectTypeOf<Anchor>().toEqualTypeOf<{ readonly line: number; readonly ratio: number }>();
    expectTypeOf(lineToBlockRatio).returns.toBeNumber();
    expectTypeOf(blockRatioToLine).parameter(0).toEqualTypeOf<LineBlock>();
  });
});
