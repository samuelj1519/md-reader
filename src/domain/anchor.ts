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

/** How a scroll anchor aligns relative to the viewport. */
export type ScrollAlignment = 'top' | 'baseline';

/** Scroll destination shared across host and webview. */
export interface ScrollTarget {
  readonly anchor: Anchor;
  readonly alignment: ScrollAlignment;
}

/** Rendered geometry for a block element in document coordinates. */
export interface BlockGeometry extends LineBlock {
  readonly top: number;
  readonly height: number;
}

/** Zero-based inclusive visible line range in the source editor. */
export interface VisibleLineRange {
  readonly startLine: number;
  readonly endLine: number;
}

/** Default reading baseline measured down from the top edge of the viewport. */
export const READING_BASELINE_RATIO = 0.15;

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
  const index = findBlockIndexForLine(blocks, line);
  return index >= 0 ? blocks[index] : undefined;
}

function findBlockIndexForLine(blocks: readonly LineBlock[], line: number): number {
  let found = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block !== undefined && block.startLine <= line) {
      found = i;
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

function ratioToIndex(ratio: number, span: number): number {
  const scaled = clampRatio(ratio) * span;
  return Math.min(span - 1, Math.floor(scaled + span * Number.EPSILON * 2));
}

/** Inverse interpolation: maps a fraction of a block back to a source line. */
export function blockRatioToLine(block: LineBlock, ratio: number): number {
  const span = block.endLine - block.startLine;
  if (span <= 0) {
    return block.startLine;
  }
  return block.startLine + ratioToIndex(ratio, span);
}

function safeViewportOffset(viewportHeight: number, baselineRatio: number): number {
  const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  return safeHeight * clampRatio(baselineRatio);
}

function anchorAtBlockPosition(block: BlockGeometry, baselineY: number): Anchor {
  const ratio = block.height > 0 ? clampRatio((baselineY - block.top) / block.height) : 0;
  return { line: blockRatioToLine(block, ratio), ratio };
}

function anchorInGap(prev: BlockGeometry, next: BlockGeometry, baselineY: number): Anchor {
  const prevBottom = prev.top + prev.height;
  const gapHeight = next.top - prevBottom;
  const lineGap = next.startLine - prev.endLine;
  if (lineGap > 0 && gapHeight > 0) {
    const fraction = clampRatio((baselineY - prevBottom) / gapHeight);
    return { line: prev.endLine + ratioToIndex(fraction, lineGap), ratio: 0 };
  }
  return { line: next.startLine, ratio: 0 };
}

/** Computes the reading-baseline scroll target corresponding to the current viewport. */
export function computeScrollTargetFromViewport(
  blocks: readonly BlockGeometry[],
  scrollTop: number,
  viewportHeight: number,
  baselineRatio: number = READING_BASELINE_RATIO,
): ScrollTarget {
  const first = blocks[0];
  if (first === undefined || !Number.isFinite(scrollTop) || scrollTop <= 1) {
    return { anchor: { line: 0, ratio: 0 }, alignment: 'top' };
  }

  const baselineY = scrollTop + safeViewportOffset(viewportHeight, baselineRatio);
  if (baselineY < first.top) {
    return { anchor: { line: first.startLine, ratio: 0 }, alignment: 'baseline' };
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block === undefined) {
      continue;
    }
    const blockBottom = block.top + block.height;
    if (baselineY < blockBottom) {
      return { anchor: anchorAtBlockPosition(block, baselineY), alignment: 'baseline' };
    }
    const next = blocks[i + 1];
    if (next !== undefined && baselineY < next.top) {
      return { anchor: anchorInGap(block, next, baselineY), alignment: 'baseline' };
    }
  }

  const last = blocks[blocks.length - 1];
  const lastLine = last === undefined ? 0 : Math.max(last.startLine, last.endLine - 1);
  return { anchor: { line: lastLine, ratio: clampRatio(1) }, alignment: 'baseline' };
}

function targetYForAnchor(blocks: readonly BlockGeometry[], anchor: Anchor): number {
  const first = blocks[0];
  if (first === undefined || anchor.line < first.startLine) {
    return 0;
  }

  const index = findBlockIndexForLine(blocks, anchor.line);
  const block = blocks[index];
  if (block === undefined) {
    return 0;
  }

  if (anchor.line < block.endLine) {
    const effectiveRatio =
      blockRatioToLine(block, anchor.ratio) === anchor.line
        ? clampRatio(anchor.ratio)
        : lineToBlockRatio(block, anchor.line);
    return block.top + effectiveRatio * block.height;
  }

  const next = blocks[index + 1];
  if (next !== undefined && next.startLine > block.endLine) {
    const prevBottom = block.top + block.height;
    const gapFraction = clampRatio(
      (anchor.line - block.endLine) / (next.startLine - block.endLine),
    );
    return prevBottom + gapFraction * Math.max(0, next.top - prevBottom);
  }

  return block.top + block.height;
}

/** Computes the scrollTop needed to position `target` in the reading view viewport. */
export function computeScrollTopForAnchor(
  blocks: readonly BlockGeometry[],
  target: ScrollTarget,
  viewportHeight: number,
  baselineRatio: number = READING_BASELINE_RATIO,
): number {
  if (blocks.length === 0) {
    return 0;
  }
  const targetY = targetYForAnchor(blocks, target.anchor);
  const offset =
    target.alignment === 'baseline' ? safeViewportOffset(viewportHeight, baselineRatio) : 0;
  return Math.max(0, targetY - offset);
}

/** Converts a reading-baseline source line back to the source editor's top visible line. */
export function baselineLineToTopLine(
  baselineLine: number,
  visibleLineCount: number,
  baselineRatio: number = READING_BASELINE_RATIO,
): number {
  if (!Number.isFinite(baselineLine) || baselineLine <= 0) {
    return 0;
  }
  const safeVisible =
    Number.isFinite(visibleLineCount) && visibleLineCount > 0 ? visibleLineCount : 0;
  const offsetLines = Math.round(safeVisible * clampRatio(baselineRatio));
  return Math.max(0, Math.floor(baselineLine) - offsetLines);
}

/** Returns true when `cursorLine` lies outside `visibleRange`. */
export function shouldSyncCursor(cursorLine: number, visibleRange: VisibleLineRange): boolean {
  return cursorLine < visibleRange.startLine || cursorLine > visibleRange.endLine;
}
