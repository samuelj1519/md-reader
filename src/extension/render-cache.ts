/** Cached rendered Markdown body and metadata for a single document snapshot. */
export interface CachedRenderBody {
  readonly html: string;
  readonly isEmpty: boolean;
  readonly hasMermaid: boolean;
}

/** Composite key ensuring cached HTML matches document state, image sizes, and webview roots. */
export interface RenderCacheKey {
  readonly uriKey: string;
  readonly version: number;
  readonly imageDimensionsVersion: number;
  readonly allowedRootsKey: string;
  readonly webviewUriSignature: string;
}

interface CacheEntry {
  readonly uriKey: string;
  readonly value: CachedRenderBody;
}

const DEFAULT_MAX_ENTRIES = 12;

function serializeKey(key: RenderCacheKey): string {
  return [
    key.uriKey,
    String(key.version),
    String(key.imageDimensionsVersion),
    key.allowedRootsKey,
    key.webviewUriSignature,
  ].join('\u0001');
}

/**
 * Small bounded LRU cache for rendered Markdown HTML keyed by document snapshot and webview state.
 * Keeps at most one entry per document URI so repeated edits never crowd out other open files.
 */
export class RenderCache {
  readonly #maxEntries: number;
  readonly #entries = new Map<string, CacheEntry>();

  constructor(maxEntries: number = DEFAULT_MAX_ENTRIES) {
    this.#maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: RenderCacheKey): CachedRenderBody | undefined {
    const cacheKey = serializeKey(key);
    const entry = this.#entries.get(cacheKey);
    if (entry === undefined) {
      return undefined;
    }
    this.#entries.delete(cacheKey);
    this.#entries.set(cacheKey, entry);
    return entry.value;
  }

  set(key: RenderCacheKey, value: CachedRenderBody): void {
    this.invalidateUri(key.uriKey);
    if (this.#entries.size >= this.#maxEntries) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.#entries.delete(oldestKey);
      }
    }
    this.#entries.set(serializeKey(key), { uriKey: key.uriKey, value });
  }

  invalidateUri(uriKey: string): void {
    for (const [cacheKey, entry] of this.#entries) {
      if (entry.uriKey === uriKey) {
        this.#entries.delete(cacheKey);
      }
    }
  }

  clear(): void {
    this.#entries.clear();
  }
}
