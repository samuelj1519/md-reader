import { describe, expect, it } from 'vitest';
import { RenderCache, type CachedRenderBody, type RenderCacheKey } from './render-cache.ts';

function makeKey(overrides: Partial<RenderCacheKey> = {}): RenderCacheKey {
  return {
    uriKey: 'file:///ws/doc.md',
    version: 1,
    imageDimensionsVersion: 0,
    allowedRootsKey: 'file:///ws',
    webviewUriSignature: 'csp\u0000https://file+.vscode-resource.vscode-cdn.net/ws/doc.md',
    ...overrides,
  };
}

function makeBody(html: string, hasMermaid: boolean = false): CachedRenderBody {
  return { html, isEmpty: html.length === 0, hasMermaid };
}

describe('RenderCache', () => {
  it('returns cached body on exact key match and misses when any key dimension changes', () => {
    const cache = new RenderCache(4);
    const key = makeKey();
    const body = makeBody('<p>hello</p>', true);

    cache.set(key, body);
    expect(cache.get(key)).toEqual(body);
    expect(cache.get(makeKey({ version: 2 }))).toBeUndefined();
    expect(cache.get(makeKey({ imageDimensionsVersion: 1 }))).toBeUndefined();
    expect(cache.get(makeKey({ allowedRootsKey: 'file:///other' }))).toBeUndefined();
    expect(cache.get(makeKey({ webviewUriSignature: 'other-panel' }))).toBeUndefined();
    expect(cache.get(makeKey({ uriKey: 'file:///ws/other.md' }))).toBeUndefined();
  });

  it('replaces previous snapshots for the same URI without crowding out other documents', () => {
    const cache = new RenderCache(2);
    const docA = makeKey({ uriKey: 'file:///a.md', version: 1 });
    const docB = makeKey({ uriKey: 'file:///b.md', version: 1 });
    const docAEdited = makeKey({ uriKey: 'file:///a.md', version: 2 });

    cache.set(docA, makeBody('<p>a1</p>'));
    cache.set(docB, makeBody('<p>b1</p>'));
    cache.set(docAEdited, makeBody('<p>a2</p>'));

    expect(cache.size).toBe(2);
    expect(cache.get(docA)).toBeUndefined();
    expect(cache.get(docB)).toEqual(makeBody('<p>b1</p>'));
    expect(cache.get(docAEdited)).toEqual(makeBody('<p>a2</p>'));
  });

  it('evicts the least recently used entry when exceeding maxEntries', () => {
    const cache = new RenderCache(2);
    const docA = makeKey({ uriKey: 'file:///a.md' });
    const docB = makeKey({ uriKey: 'file:///b.md' });
    const docC = makeKey({ uriKey: 'file:///c.md' });

    cache.set(docA, makeBody('<p>a</p>'));
    cache.set(docB, makeBody('<p>b</p>'));
    // Access docA so docB becomes least recently used.
    expect(cache.get(docA)).toEqual(makeBody('<p>a</p>'));

    cache.set(docC, makeBody('<p>c</p>'));
    expect(cache.size).toBe(2);
    expect(cache.get(docB)).toBeUndefined();
    expect(cache.get(docA)).toEqual(makeBody('<p>a</p>'));
    expect(cache.get(docC)).toEqual(makeBody('<p>c</p>'));
  });

  it('supports targeted URI invalidation and full cache clearing', () => {
    const cache = new RenderCache(4);
    const docA = makeKey({ uriKey: 'file:///a.md' });
    const docB = makeKey({ uriKey: 'file:///b.md' });

    cache.set(docA, makeBody('<p>a</p>'));
    cache.set(docB, makeBody('<p>b</p>'));

    cache.invalidateUri('file:///a.md');
    expect(cache.get(docA)).toBeUndefined();
    expect(cache.get(docB)).toEqual(makeBody('<p>b</p>'));

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get(docB)).toBeUndefined();
  });
});
