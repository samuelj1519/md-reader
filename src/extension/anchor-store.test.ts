import { describe, expect, it } from 'vitest';
import { AnchorStore } from './anchor-store.ts';

describe('AnchorStore', () => {
  it('stores and returns per-document scroll targets', () => {
    const store = new AnchorStore();
    const target = { anchor: { line: 12, ratio: 0.4 }, alignment: 'baseline' as const };
    store.setTarget('file:///a.md', target);
    expect(store.getTarget('file:///a.md')).toEqual(target);
    expect(store.getTarget('file:///b.md')).toBeUndefined();
  });

  it('consumes pending source restore matching viewColumn and expiry', () => {
    const store = new AnchorStore();
    const request = {
      target: { anchor: { line: 8, ratio: 0 }, alignment: 'top' as const },
      forceCursorLine: 10,
      viewColumn: 2,
      expiresAt: 1000,
    };
    store.setPendingSourceRestore('file:///a.md', request);
    // Mismatched column does not consume the request.
    expect(store.consumePendingSourceRestore('file:///a.md', 1, 500)).toBeUndefined();
    expect(store.consumePendingSourceRestore('file:///a.md', 2, 500)).toEqual(request);
    expect(store.consumePendingSourceRestore('file:///a.md', 2, 500)).toBeUndefined();

    // Expired request is discarded and returns undefined.
    store.setPendingSourceRestore('file:///a.md', request);
    expect(store.consumePendingSourceRestore('file:///a.md', 2, 1001)).toBeUndefined();
    expect(store.consumePendingSourceRestore('file:///a.md', 2, 500)).toBeUndefined();

    // Manual clear cancels the pending request.
    store.setPendingSourceRestore('file:///a.md', request);
    store.clearPendingSourceRestore('file:///a.md');
    expect(store.consumePendingSourceRestore('file:///a.md', 2, 500)).toBeUndefined();

    store.setPendingHeading('file:///a.md', 'usage');
    expect(store.consumePendingHeading('file:///a.md')).toBe('usage');
    expect(store.consumePendingHeading('file:///a.md')).toBeUndefined();
  });

  it('caches positive rounded image dimensions and ignores invalid values', () => {
    const store = new AnchorStore();
    store.setImageDimensions('img', { width: 300.4, height: 199.6 });
    expect(store.getImageDimensions('img')).toEqual({ width: 300, height: 200 });

    store.setImageDimensions('bad-zero', { width: 0, height: 100 });
    store.setImageDimensions('bad-nan', { width: Number.NaN, height: 100 });
    store.setImageDimensions('', { width: 100, height: 100 });
    expect(store.getImageDimensions('bad-zero')).toBeUndefined();
    expect(store.getImageDimensions('bad-nan')).toBeUndefined();
    expect(store.getImageDimensions('')).toBeUndefined();
  });

  it('evicts the oldest image cache entry when exceeding capacity', () => {
    const store = new AnchorStore();
    for (let i = 0; i <= 500; i += 1) {
      store.setImageDimensions(`img-${String(i)}`, { width: 10, height: 10 });
    }
    expect(store.getImageDimensions('img-0')).toBeUndefined();
    expect(store.getImageDimensions('img-500')).toEqual({ width: 10, height: 10 });
  });

  it('tracks imageDimensionsVersion only on new or changed valid dimensions', () => {
    const store = new AnchorStore();
    expect(store.imageDimensionsVersion).toBe(0);

    store.setImageDimensions('', { width: 10, height: 10 });
    store.setImageDimensions('img-a', { width: 0, height: 10 });
    expect(store.imageDimensionsVersion).toBe(0);

    store.setImageDimensions('img-a', { width: 100.2, height: 200.4 });
    expect(store.imageDimensionsVersion).toBe(1);

    // Same rounded value does not bump the version.
    store.setImageDimensions('img-a', { width: 100.1, height: 199.9 });
    expect(store.imageDimensionsVersion).toBe(1);

    store.setImageDimensions('img-a', { width: 120, height: 200 });
    expect(store.imageDimensionsVersion).toBe(2);

    store.setImageDimensions('img-b', { width: 50, height: 50 });
    expect(store.imageDimensionsVersion).toBe(3);
  });
});
