import { describe, expect, it } from 'vitest';
import type { ScrollTarget } from '../domain/anchor.ts';
import { ScrollTracker } from './scroll-tracker.ts';

const lockedTarget: ScrollTarget = {
  anchor: { line: 40, ratio: 0.2 },
  alignment: 'top',
};
const liveTarget: ScrollTarget = {
  anchor: { line: 80, ratio: 0.5 },
  alignment: 'baseline',
};

describe('ScrollTracker', () => {
  it('recognizes late programmatic scroll after stabilization without marking user scroll', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 0);
    expect(tracker.finishStabilization()).toBe(false);
    expect(tracker.canRealign()).toBe(true);

    // Late image load triggers realignment past the 450ms stabilization window.
    tracker.recordProgrammaticScroll(300, 420);
    expect(tracker.onScrollEvent(421)).toBe('programmatic');
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);
  });

  it('does not swallow immediate user scroll right after programmatic scroll', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 0);
    tracker.recordProgrammaticScroll(0, 500);

    // Scrollbar drag or rapid scroll lands far from programmatic target.
    expect(tracker.onScrollEvent(650)).toBe('user');
    expect(tracker.hasUserScrolled).toBe(true);
    expect(tracker.finishStabilization()).toBe(false);
    expect(tracker.canRealign()).toBe(false);
  });

  it('catches real vertical wheel scroll even within programmatic tolerance', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 0);
    tracker.recordProgrammaticScroll(0, 500);
    tracker.onWheel(12, 500);
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.onScrollEvent(501)).toBe('user');
    expect(tracker.hasUserScrolled).toBe(true);
    expect(tracker.canRealign()).toBe(false);
  });

  it('ignores pure horizontal wheel and preserves programmatic scroll recognition', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 0);
    tracker.recordProgrammaticScroll(0, 500);
    tracker.onWheel(0, 500);
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);
    expect(tracker.onScrollEvent(500)).toBe('programmatic');
    expect(tracker.hasUserScrolled).toBe(false);
  });

  it('keeps lock when vertical wheel does not move the document viewport', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 500);
    tracker.onWheel(12, 500);
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(lockedTarget);

    tracker.recordProgrammaticScroll(500, 620);
    expect(tracker.onScrollEvent(620)).toBe('programmatic');
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);
  });

  it('keeps lock on non-scrolling keys and unlocks once viewport actually moves', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 0);
    tracker.onScrollKey(0);
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(lockedTarget);

    expect(tracker.onScrollEvent(0)).toBe('unchanged');
    expect(tracker.hasUserScrolled).toBe(false);

    expect(tracker.onScrollEvent(40)).toBe('user');
    expect(tracker.hasUserScrolled).toBe(true);
    expect(tracker.canRealign()).toBe(false);
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(liveTarget);
  });

  it('requires touch movement threshold and actual vertical scroll to unlock', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 500);

    // Tap (touchstart + small jitter + touchend) must not record intent or unlock.
    tracker.onTouchStart(100, 500);
    expect(tracker.onTouchMove(104)).toBe(false);
    tracker.onTouchEnd();
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);

    // Touch drag >= 6px records intent without immediately unlocking.
    tracker.onTouchStart(100, 500);
    expect(tracker.onTouchMove(108)).toBe(true);
    expect(tracker.hasUserScrolled).toBe(false);
    expect(tracker.canRealign()).toBe(true);

    // Vertical scroll confirms user scrolling and unlocks.
    expect(tracker.onScrollEvent(508)).toBe('user');
    expect(tracker.hasUserScrolled).toBe(true);
    expect(tracker.canRealign()).toBe(false);
  });

  it('preserves locked initial target after stabilization until user scrolls vertically', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 0);
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(lockedTarget);
    expect(tracker.resolvePreservedTarget(liveTarget)).toEqual(lockedTarget);

    // Stabilization end must not overwrite a locked source-to-reading anchor.
    expect(tracker.finishStabilization()).toBe(false);
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(lockedTarget);
    expect(tracker.resolvePreservedTarget(liveTarget)).toEqual(lockedTarget);

    // Heading navigation has lockedTarget = null, so it syncs at stabilization end.
    tracker.beginNavigation(null, 'intro', 0);
    expect(tracker.finishStabilization()).toBe(true);
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(liveTarget);
    expect(tracker.resolvePreservedTarget(liveTarget)).toEqual(liveTarget);

    // After real user vertical scroll, both flush and preserved return live target.
    tracker.beginNavigation(lockedTarget, null, 0);
    expect(tracker.onScrollEvent(48)).toBe('user');
    expect(tracker.resolveFlushTarget(liveTarget)).toEqual(liveTarget);
    expect(tracker.resolvePreservedTarget(liveTarget)).toEqual(liveTarget);
  });

  it('does not arm programmatic expectation when scroll position did not change', () => {
    const tracker = new ScrollTracker();
    tracker.beginNavigation(lockedTarget, null, 200);
    tracker.recordProgrammaticScroll(200, 200);
    expect(tracker.onScrollEvent(200)).toBe('unchanged');
    expect(tracker.hasUserScrolled).toBe(false);

    expect(tracker.onScrollEvent(201)).toBe('user');
    expect(tracker.hasUserScrolled).toBe(true);
  });
});
