import { describe, expect, it } from 'vitest';
import {
  READING_BASELINE_RATIO,
  baselineLineToTopLine,
  blockRatioToLine,
  clampRatio,
  computeScrollTargetFromViewport,
  computeScrollTopForAnchor,
  findBlockForLine,
  lineToBlockRatio,
  shouldSyncCursor,
  type Anchor,
  type BlockGeometry,
  type LineBlock,
} from './anchor.ts';

const blocks: readonly LineBlock[] = [
  { startLine: 0, endLine: 3 },
  { startLine: 4, endLine: 14 },
  { startLine: 16, endLine: 17 },
];

const geometries: readonly BlockGeometry[] = [
  { startLine: 0, endLine: 3, top: 0, height: 100 },
  { startLine: 4, endLine: 14, top: 140, height: 400 },
  { startLine: 16, endLine: 17, top: 600, height: 100 },
];

const origin: Anchor = { line: 0, ratio: 0 };

describe('clampRatio', () => {
  it('keeps ratios inside [0, 1)', () => {
    expect(origin.line).toBe(0);
    expect(clampRatio(-1)).toBe(0);
    expect(clampRatio(0)).toBe(0);
    expect(clampRatio(Number.NaN)).toBe(0);
    expect(clampRatio(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(clampRatio(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampRatio(0.5)).toBe(0.5);
    expect(clampRatio(1)).toBeLessThan(1);
    expect(clampRatio(2.5)).toBeLessThan(1);
  });
});

describe('findBlockForLine', () => {
  it('finds the containing block', () => {
    expect(findBlockForLine(blocks, 7)).toEqual({ startLine: 4, endLine: 14 });
  });

  it('falls back to the nearest preceding block for gap lines', () => {
    expect(findBlockForLine(blocks, 15)).toEqual({ startLine: 4, endLine: 14 });
  });

  it('returns the last block for lines after the final block', () => {
    expect(findBlockForLine(blocks, 99)).toEqual({ startLine: 16, endLine: 17 });
  });

  it('returns undefined before the first block or for empty input', () => {
    expect(findBlockForLine(blocks, -1)).toBeUndefined();
    expect(findBlockForLine([], 0)).toBeUndefined();
  });
});

describe('block interpolation', () => {
  const block: LineBlock = { startLine: 4, endLine: 14 };

  it('round-trips every line inside a block', () => {
    for (let line = block.startLine; line < block.endLine; line += 1) {
      expect(blockRatioToLine(block, lineToBlockRatio(block, line))).toBe(line);
    }
  });

  it('round-trips line 25 in [10, 32) without floating-point off-by-one error', () => {
    const regression: LineBlock = { startLine: 10, endLine: 32 };
    expect(blockRatioToLine(regression, lineToBlockRatio(regression, 25))).toBe(25);
  });

  it('round-trips every legal line across block spans 1 to 400', () => {
    for (let span = 1; span <= 400; span += 1) {
      const current: LineBlock = { startLine: 10, endLine: 10 + span };
      for (let line = current.startLine; line < current.endLine; line += 1) {
        expect(blockRatioToLine(current, lineToBlockRatio(current, line))).toBe(line);
      }
      expect(blockRatioToLine(current, 0)).toBe(10);
      expect(blockRatioToLine(current, 1)).toBe(10 + span - 1);
      expect(blockRatioToLine(current, 1 - Number.EPSILON)).toBe(10 + span - 1);
    }
  });

  it('maps the block start and out-of-range inputs safely', () => {
    expect(lineToBlockRatio(block, 4)).toBe(0);
    expect(lineToBlockRatio(block, 0)).toBe(0);
    expect(lineToBlockRatio(block, 14)).toBeLessThan(1);
    expect(blockRatioToLine(block, 0)).toBe(4);
    expect(blockRatioToLine(block, -0.5)).toBe(4);
    expect(blockRatioToLine(block, 1)).toBe(13);
    expect(blockRatioToLine(block, 2)).toBe(13);
  });

  it('handles empty and inverted blocks', () => {
    const empty: LineBlock = { startLine: 5, endLine: 5 };
    const inverted: LineBlock = { startLine: 8, endLine: 5 };
    expect(lineToBlockRatio(empty, 5)).toBe(0);
    expect(blockRatioToLine(empty, 0.7)).toBe(5);
    expect(lineToBlockRatio(inverted, 6)).toBe(0);
    expect(blockRatioToLine(inverted, 0.5)).toBe(8);
  });
});

describe('viewport scroll target conversion', () => {
  it('returns top origin when scrollTop is at top or blocks are empty', () => {
    expect(computeScrollTargetFromViewport([], 200, 600)).toEqual({
      anchor: { line: 0, ratio: 0 },
      alignment: 'top',
    });
    expect(computeScrollTargetFromViewport(geometries, 0, 600)).toEqual({
      anchor: { line: 0, ratio: 0 },
      alignment: 'top',
    });
    expect(computeScrollTargetFromViewport(geometries, 1, 600)).toEqual({
      anchor: { line: 0, ratio: 0 },
      alignment: 'top',
    });
  });

  it('maps viewport baseline inside a block using linear interpolation', () => {
    // viewportHeight = 400 -> baseline offset = 60. scrollTop = 280 -> baselineY = 340.
    // block [4, 14) spans top=140..540 (height=400) -> ratio = 0.5 -> line = 9.
    const target = computeScrollTargetFromViewport(geometries, 280, 400, READING_BASELINE_RATIO);
    expect(target.alignment).toBe('baseline');
    expect(target.anchor.line).toBe(9);
    expect(target.anchor.ratio).toBeCloseTo(0.5, 6);
  });

  it('maps baseline in a gap between blocks to the gap line', () => {
    const target = computeScrollTargetFromViewport(geometries, 520, 400, 0.1);
    // baselineY = 560, between block[1] bottom (540) and block[2] top (600)
    expect(target).toEqual({
      anchor: { line: 14, ratio: 0 },
      alignment: 'baseline',
    });
  });

  it('maps baseline before first block and after last block', () => {
    const shifted: readonly BlockGeometry[] = [{ startLine: 2, endLine: 4, top: 200, height: 100 }];
    expect(computeScrollTargetFromViewport(shifted, 10, 400, 0.1)).toEqual({
      anchor: { line: 2, ratio: 0 },
      alignment: 'baseline',
    });
    const after = computeScrollTargetFromViewport(geometries, 900, 400, READING_BASELINE_RATIO);
    expect(after.alignment).toBe('baseline');
    expect(after.anchor.line).toBe(16);
    expect(after.anchor.ratio).toBeLessThan(1);
  });

  it('computes scrollTop for top and baseline alignments', () => {
    expect(
      computeScrollTopForAnchor(
        geometries,
        { anchor: { line: 9, ratio: 0.5 }, alignment: 'baseline' },
        400,
      ),
    ).toBeCloseTo(280, 4);

    // Source -> Reading sends { line: 9, ratio: 0 } with alignment: 'top'.
    // Since ratio=0 maps to line 4 (not 9), helper interpolates line 9 inside [4, 14).
    expect(
      computeScrollTopForAnchor(
        geometries,
        { anchor: { line: 9, ratio: 0 }, alignment: 'top' },
        400,
      ),
    ).toBeCloseTo(340, 4);
  });

  it('preserves sub-line ratio for tall single-line blocks', () => {
    const tallBlock: readonly BlockGeometry[] = [
      { startLine: 10, endLine: 11, top: 500, height: 300 },
    ];
    expect(
      computeScrollTopForAnchor(
        tallBlock,
        { anchor: { line: 10, ratio: 0.6 }, alignment: 'top' },
        400,
      ),
    ).toBeCloseTo(680, 4);
  });

  it('handles empty blocks, before-first, gap, and after-last targets', () => {
    expect(
      computeScrollTopForAnchor([], { anchor: { line: 5, ratio: 0 }, alignment: 'top' }, 400),
    ).toBe(0);
    const shifted: readonly BlockGeometry[] = [{ startLine: 2, endLine: 4, top: 200, height: 100 }];
    expect(
      computeScrollTopForAnchor(shifted, { anchor: { line: 0, ratio: 0 }, alignment: 'top' }, 400),
    ).toBe(0);
    // Gap line 15 between endLine 14 (bottom 540) and startLine 16 (top 600) -> 570
    expect(
      computeScrollTopForAnchor(
        geometries,
        { anchor: { line: 15, ratio: 0 }, alignment: 'top' },
        400,
      ),
    ).toBeCloseTo(570, 4);
    expect(
      computeScrollTopForAnchor(
        geometries,
        { anchor: { line: 50, ratio: 0 }, alignment: 'top' },
        400,
      ),
    ).toBe(700);
  });
});

describe('baselineLineToTopLine', () => {
  it('shifts reading baseline back up by the baseline fraction of visible lines', () => {
    expect(baselineLineToTopLine(50, 40, 0.15)).toBe(44);
    expect(baselineLineToTopLine(2, 40, 0.15)).toBe(0);
    expect(baselineLineToTopLine(0, 40, 0.15)).toBe(0);
    expect(baselineLineToTopLine(-5, 40, 0.15)).toBe(0);
    expect(baselineLineToTopLine(Number.NaN, 40, 0.15)).toBe(0);
    expect(baselineLineToTopLine(12.9, 0, 0.15)).toBe(12);
  });
});

describe('shouldSyncCursor', () => {
  const range = { startLine: 20, endLine: 60 };

  it('returns false when cursor is inside the visible range including edges', () => {
    expect(shouldSyncCursor(20, range)).toBe(false);
    expect(shouldSyncCursor(40, range)).toBe(false);
    expect(shouldSyncCursor(60, range)).toBe(false);
  });

  it('returns true when cursor is above or below the visible range', () => {
    expect(shouldSyncCursor(19, range)).toBe(true);
    expect(shouldSyncCursor(61, range)).toBe(true);
  });
});
