import type { ScrollTarget } from '../domain/anchor.ts';

/** Natural pixel dimensions cached for a rendered image. */
export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** One-shot instruction applied when switching back to the source editor. */
export interface SourceRestoreRequest {
  readonly target: ScrollTarget;
  readonly forceCursorLine: number | null;
  readonly viewColumn: number | null;
  readonly expiresAt: number;
}

const MAX_IMAGE_CACHE_SIZE = 500;

/**
 * In-memory per-document state shared between the source editor and reading view.
 * Stores latest reading anchors, pending restore requests, and cached image sizes.
 */
export class AnchorStore {
  readonly #targets = new Map<string, ScrollTarget>();
  readonly #pendingSourceRestores = new Map<string, SourceRestoreRequest>();
  readonly #pendingHeadings = new Map<string, string>();
  readonly #imageDimensions = new Map<string, ImageDimensions>();
  #imageDimensionsVersion = 0;

  get imageDimensionsVersion(): number {
    return this.#imageDimensionsVersion;
  }

  setTarget(uriKey: string, target: ScrollTarget): void {
    this.#targets.set(uriKey, target);
  }

  getTarget(uriKey: string): ScrollTarget | undefined {
    return this.#targets.get(uriKey);
  }

  setPendingSourceRestore(uriKey: string, request: SourceRestoreRequest): void {
    this.#pendingSourceRestores.set(uriKey, request);
  }

  clearPendingSourceRestore(uriKey: string): void {
    this.#pendingSourceRestores.delete(uriKey);
  }

  consumePendingSourceRestore(
    uriKey: string,
    viewColumn: number | null,
    now: number = Date.now(),
  ): SourceRestoreRequest | undefined {
    const request = this.#pendingSourceRestores.get(uriKey);
    if (request === undefined) {
      return undefined;
    }
    if (now > request.expiresAt) {
      this.#pendingSourceRestores.delete(uriKey);
      return undefined;
    }
    if (request.viewColumn !== null && viewColumn !== request.viewColumn) {
      return undefined;
    }
    this.#pendingSourceRestores.delete(uriKey);
    return request;
  }

  setPendingHeading(uriKey: string, headingId: string): void {
    this.#pendingHeadings.set(uriKey, headingId);
  }

  consumePendingHeading(uriKey: string): string | undefined {
    const headingId = this.#pendingHeadings.get(uriKey);
    if (headingId !== undefined) {
      this.#pendingHeadings.delete(uriKey);
    }
    return headingId;
  }

  setImageDimensions(key: string, dimensions: ImageDimensions): void {
    if (
      key.length === 0 ||
      !Number.isFinite(dimensions.width) ||
      !Number.isFinite(dimensions.height) ||
      dimensions.width <= 0 ||
      dimensions.height <= 0
    ) {
      return;
    }
    const rounded: ImageDimensions = {
      width: Math.round(dimensions.width),
      height: Math.round(dimensions.height),
    };
    const existing = this.#imageDimensions.get(key);
    if (existing !== undefined) {
      this.#imageDimensions.delete(key);
      if (existing.width !== rounded.width || existing.height !== rounded.height) {
        this.#imageDimensionsVersion += 1;
      }
    } else {
      if (this.#imageDimensions.size >= MAX_IMAGE_CACHE_SIZE) {
        const oldestKey = this.#imageDimensions.keys().next().value;
        if (oldestKey !== undefined) {
          this.#imageDimensions.delete(oldestKey);
        }
      }
      this.#imageDimensionsVersion += 1;
    }
    this.#imageDimensions.set(key, rounded);
  }

  getImageDimensions(key: string): ImageDimensions | undefined {
    return this.#imageDimensions.get(key);
  }
}
