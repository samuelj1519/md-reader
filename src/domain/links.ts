/** Generates collision-free heading IDs within a single document. */
export interface HeadingSlugger {
  next(text: string): string;
}

/** Classification of a link href found in rendered Markdown. */
export type ClassifiedLink =
  | { readonly kind: 'fragment'; readonly fragment: string }
  | { readonly kind: 'markdown'; readonly path: string; readonly fragment: string | null }
  | { readonly kind: 'external'; readonly href: string }
  | { readonly kind: 'otherLocal'; readonly path: string; readonly fragment: string | null }
  | { readonly kind: 'ignored' };

const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const ALLOWED_EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const MARKDOWN_EXTENSION_PATTERN = /\.(?:md|markdown)$/i;
const SLUG_STRIP_PATTERN = /[^\p{L}\p{N}_-]+/gu;

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Converts heading text into a lowercase URL-safe anchor slug. */
export function slugifyHeading(text: string): string {
  const normalized = text
    .trim()
    .toLowerCase()
    .replaceAll(/[\s\t]+/g, '-')
    .replaceAll(SLUG_STRIP_PATTERN, '')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  return normalized.length > 0 ? normalized : 'section';
}

/** Creates a stateful heading slugger that deduplicates repeated slugs. */
export function createHeadingSlugger(): HeadingSlugger {
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();

  return {
    next(text: string): string {
      const base = slugifyHeading(text);
      if (!used.has(base)) {
        used.add(base);
        nextSuffix.set(base, 1);
        return base;
      }
      let suffix = nextSuffix.get(base) ?? 1;
      while (used.has(`${base}-${String(suffix)}`)) {
        suffix += 1;
      }
      const candidate = `${base}-${String(suffix)}`;
      used.add(candidate);
      nextSuffix.set(base, suffix + 1);
      return candidate;
    },
  };
}

function splitPathAndFragment(rawHref: string): { path: string; fragment: string | null } {
  const hashIndex = rawHref.indexOf('#');
  const beforeHash = hashIndex >= 0 ? rawHref.slice(0, hashIndex) : rawHref;
  const rawFragment = hashIndex >= 0 ? rawHref.slice(hashIndex + 1) : '';
  const queryIndex = beforeHash.indexOf('?');
  const path = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const fragment = rawFragment.length > 0 ? safeDecodeURIComponent(rawFragment) : null;
  return { path, fragment };
}

/** Classifies a raw Markdown link target for safe handling by host and webview. */
export function classifyLink(rawHref: string): ClassifiedLink {
  const trimmed = rawHref.trim();
  if (trimmed.length === 0 || trimmed.startsWith('//')) {
    return { kind: 'ignored' };
  }

  if (trimmed.startsWith('#')) {
    const fragment = safeDecodeURIComponent(trimmed.slice(1));
    return fragment.length > 0 ? { kind: 'fragment', fragment } : { kind: 'ignored' };
  }

  const schemeMatch = SCHEME_PATTERN.exec(trimmed);
  if (schemeMatch !== null) {
    const scheme = schemeMatch[0].toLowerCase();
    return ALLOWED_EXTERNAL_SCHEMES.has(scheme)
      ? { kind: 'external', href: trimmed }
      : { kind: 'ignored' };
  }

  const { path, fragment } = splitPathAndFragment(trimmed);
  if (path.length === 0) {
    return fragment !== null ? { kind: 'fragment', fragment } : { kind: 'ignored' };
  }

  if (MARKDOWN_EXTENSION_PATTERN.test(path)) {
    return { kind: 'markdown', path, fragment };
  }

  return { kind: 'otherLocal', path, fragment };
}
