import { describe, expect, it } from 'vitest';
import {
  blockRatioToLine,
  clampRatio,
  findBlockForLine,
  lineToBlockRatio,
  type Anchor,
  type LineBlock,
} from './anchor.ts';

const blocks: readonly LineBlock[] = [
  { startLine: 0, endLine: 3 },
  { startLine: 4, endLine: 14 },
  { startLine: 16, endLine: 17 },
];

const origin: Anchor = { line: 0, ratio: 0 };

describe('clampRatio', () => {
  it('keeps ratios inside [0, 1)', () => {
    expect(origin.line).toBe(0);
    expect(clampRatio(-1)).toBe(0);
    expect(clampRatio(Number.NaN)).toBe(0);
    expect(clampRatio(0.5)).toBe(0.5);
    expect(clampRatio(1)).toBeLessThan(1);
  });
});

describe('findBlockForLine', () => {
  it('finds the containing block', () => {
    expect(findBlockForLine(blocks, 7)).toEqual({ startLine: 4, endLine: 14 });
  });

  it('falls back to the nearest preceding block for gap lines', () => {
    expect(findBlockForLine(blocks, 15)).toEqual({ startLine: 4, endLine: 14 });
  });

  it('returns undefined before the first block', () => {
    expect(findBlockForLine(blocks, -1)).toBeUndefined();
  });
});

describe('block interpolation', () => {
  const block: LineBlock = { startLine: 4, endLine: 14 };

  it('round-trips every line inside a block', () => {
    for (let line = block.startLine; line < block.endLine; line += 1) {
      expect(blockRatioToLine(block, lineToBlockRatio(block, line))).toBe(line);
    }
  });

  it('maps the block start to ratio 0', () => {
    expect(lineToBlockRatio(block, 4)).toBe(0);
    expect(blockRatioToLine(block, 0)).toBe(4);
  });

  it('handles empty blocks', () => {
    const empty: LineBlock = { startLine: 5, endLine: 5 };
    expect(lineToBlockRatio(empty, 5)).toBe(0);
    expect(blockRatioToLine(empty, 0.7)).toBe(5);
  });
});
