import type { ScrollTarget } from '../domain/anchor.ts';

const PROGRAMMATIC_SCROLL_TOLERANCE_PX = 2;
const TOUCH_SCROLL_THRESHOLD_PX = 6;
const MIN_SCROLL_DELTA_PX = 0.5;

/**
 * Distinguishes programmatic scroll alignment from genuine user scrolling
 * without relying on a blind time window that can swallow real scrolls or
 * misclassify late layout-driven realignments.
 */
export class ScrollTracker {
  #lockedTarget: ScrollTarget | null = null;
  #lockedHeadingId: string | null = null;
  #hasUserScrolled = false;
  #isStabilizing = false;
  #pendingProgrammaticY: number | null = null;
  #lastScrollY: number | null = null;
  #userIntentY: number | null = null;
  #touchStartY: number | null = null;
  #touchStartScrollY: number | null = null;

  get lockedTarget(): ScrollTarget | null {
    return this.#lockedTarget;
  }

  get lockedHeadingId(): string | null {
    return this.#lockedHeadingId;
  }

  get hasUserScrolled(): boolean {
    return this.#hasUserScrolled;
  }

  beginNavigation(target: ScrollTarget | null, headingId: string | null, currentY?: number): void {
    this.#lockedTarget = target;
    this.#lockedHeadingId = headingId;
    this.#hasUserScrolled = false;
    this.#isStabilizing = true;
    this.#pendingProgrammaticY = null;
    this.#lastScrollY = currentY ?? null;
    this.#userIntentY = null;
    this.#touchStartY = null;
    this.#touchStartScrollY = null;
  }

  recordProgrammaticScroll(prevY: number, actualY: number): void {
    this.#lastScrollY = actualY;
    if (Math.abs(actualY - prevY) >= MIN_SCROLL_DELTA_PX) {
      this.#pendingProgrammaticY = actualY;
      this.#userIntentY = null;
    }
  }

  finishStabilization(): boolean {
    if (!this.#isStabilizing) {
      return false;
    }
    this.#isStabilizing = false;
    return !this.#hasUserScrolled && this.#lockedHeadingId !== null;
  }

  canRealign(): boolean {
    return (
      !this.#hasUserScrolled && (this.#lockedTarget !== null || this.#lockedHeadingId !== null)
    );
  }

  cancelStabilization(): void {
    this.#markUserScrolled();
  }

  onWheel(deltaY: number, currentY: number): void {
    if (deltaY !== 0) {
      this.#recordUserIntent(currentY);
    }
  }

  onTouchStart(clientY: number, currentY: number): void {
    this.#touchStartY = clientY;
    this.#touchStartScrollY = currentY;
  }

  onTouchMove(clientY: number): boolean {
    if (this.#touchStartY === null || this.#touchStartScrollY === null) {
      return false;
    }
    if (Math.abs(clientY - this.#touchStartY) >= TOUCH_SCROLL_THRESHOLD_PX) {
      this.#recordUserIntent(this.#touchStartScrollY);
      return true;
    }
    return false;
  }

  onTouchEnd(): void {
    this.#touchStartY = null;
    this.#touchStartScrollY = null;
  }

  onScrollKey(currentY: number): void {
    this.#recordUserIntent(currentY);
  }

  onScrollEvent(currentY: number): 'programmatic' | 'user' | 'unchanged' {
    if (this.#hasUserMovedVertically(currentY)) {
      this.#lastScrollY = currentY;
      this.#markUserScrolled();
      return 'user';
    }
    if (this.#pendingProgrammaticY !== null) {
      const expectedY = this.#pendingProgrammaticY;
      this.#pendingProgrammaticY = null;
      this.#lastScrollY = currentY;
      if (Math.abs(currentY - expectedY) <= PROGRAMMATIC_SCROLL_TOLERANCE_PX) {
        this.#userIntentY = null;
        return 'programmatic';
      }
      this.#markUserScrolled();
      return 'user';
    }
    if (
      this.#lastScrollY !== null &&
      Math.abs(currentY - this.#lastScrollY) < MIN_SCROLL_DELTA_PX
    ) {
      return 'unchanged';
    }
    this.#lastScrollY = currentY;
    this.#markUserScrolled();
    return 'user';
  }

  resolveFlushTarget(liveTarget: ScrollTarget): ScrollTarget {
    if (!this.#hasUserScrolled && this.#lockedTarget !== null) {
      return this.#lockedTarget;
    }
    return liveTarget;
  }

  resolvePreservedTarget(liveTarget: ScrollTarget): ScrollTarget {
    if (!this.#hasUserScrolled && this.#lockedTarget !== null) {
      return this.#lockedTarget;
    }
    return liveTarget;
  }

  #hasUserMovedVertically(currentY: number): boolean {
    return (
      this.#userIntentY !== null && Math.abs(currentY - this.#userIntentY) >= MIN_SCROLL_DELTA_PX
    );
  }

  #recordUserIntent(currentY: number): void {
    this.#userIntentY ??= currentY;
  }

  #markUserScrolled(): void {
    this.#hasUserScrolled = true;
    this.#isStabilizing = false;
    this.#pendingProgrammaticY = null;
    this.#userIntentY = null;
  }
}
