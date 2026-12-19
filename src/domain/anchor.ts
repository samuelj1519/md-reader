/**
 * Scroll anchor shared by the source editor and the reading view.
 *
 * `line` is a zero-based source line. `ratio` is the fractional position inside
 * that line's rendered block, in the range [0, 1).
 */
export interface Anchor {
  readonly line: number;
  readonly ratio: number;
}

/** A rendered block that maps to source lines [startLine, endLine). */
export interface LineBlock {
  readonly startLine: number;
  readonly endLine: number;
}

export function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return 0;
  }
  return Math.min(ratio, 1 - Number.EPSILON);
}

/** Returns the block containing `line`, or the nearest preceding block. */
export function findBlockForLine(
  blocks: readonly LineBlock[],
  line: number,
): LineBlock | undefined {
  let found: LineBlock | undefined;
  for (const block of blocks) {
    if (block.startLine <= line) {
      found = block;
    } else {
      break;
    }
  }
  return found;
}

/** Linear interpolation: maps a source line inside a block to a fraction of the block. */
export function lineToBlockRatio(block: LineBlock, line: number): number {
  const span = block.endLine - block.startLine;
  if (span <= 0) {
    return 0;
  }
  return clampRatio((line - block.startLine) / span);
}

/** Inverse interpolation: maps a fraction of a block back to a source line. */
export function blockRatioToLine(block: LineBlock, ratio: number): number {
  const span = block.endLine - block.startLine;
  if (span <= 0) {
    return block.startLine;
  }
  return block.startLine + Math.floor(clampRatio(ratio) * span);
}
