/** Minimal URI shape for pure path-boundary checks without depending on `vscode`. */
export interface PathUriLike {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
}

const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:$/;

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeSegmentForCompare(segment: string, index: number): string {
  return index === 0 && WINDOWS_DRIVE_PATTERN.test(segment) ? segment.toLowerCase() : segment;
}

function pushSegment(stack: string[], segment: string): boolean {
  if (segment.length === 0 || segment === '.') {
    return true;
  }
  if (segment !== '..') {
    stack.push(segment);
    return true;
  }
  if (stack.length === 0) {
    return false;
  }
  const first = stack[0];
  if (stack.length === 1 && first !== undefined && WINDOWS_DRIVE_PATTERN.test(first)) {
    return false;
  }
  stack.pop();
  return true;
}

/** Normalizes a POSIX-like (or backslash-delimited) path into resolved path segments. */
export function normalizePathSegments(posixPath: string): readonly string[] | null {
  const parts = posixPath.replaceAll('\\', '/').split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!pushSegment(stack, part)) {
      return null;
    }
  }
  return stack;
}

/** Checks by path segment equality whether `target` stays within `root`. */
export function isUriWithinRoot(target: PathUriLike, root: PathUriLike): boolean {
  if (target.scheme !== root.scheme || target.authority !== root.authority) {
    return false;
  }
  const targetSegments = normalizePathSegments(target.path);
  const rootSegments = normalizePathSegments(root.path);
  if (
    targetSegments === null ||
    rootSegments === null ||
    targetSegments.length < rootSegments.length
  ) {
    return false;
  }
  for (let i = 0; i < rootSegments.length; i += 1) {
    const rootSegment = rootSegments[i];
    const targetSegment = targetSegments[i];
    if (rootSegment === undefined || targetSegment === undefined) {
      return false;
    }
    if (
      normalizeSegmentForCompare(targetSegment, i) !== normalizeSegmentForCompare(rootSegment, i)
    ) {
      return false;
    }
  }
  return true;
}

function extractCleanRelativePath(rawRelativePath: string): string | null {
  const beforeQueryOrHash = rawRelativePath.split(/[?#]/)[0] ?? '';
  const decoded = safeDecodeURIComponent(beforeQueryOrHash).trim();
  if (
    decoded.length === 0 ||
    decoded.includes('\0') ||
    decoded.startsWith('/') ||
    decoded.startsWith('\\')
  ) {
    return null;
  }
  return decoded;
}

/**
 * Resolves a relative path against `documentUri`'s parent directory and ensures
 * the normalized target stays inside at least one URI in `allowedRoots`.
 */
export function resolveRelativePathWithinRoots(
  documentUri: PathUriLike,
  rawRelativePath: string,
  allowedRoots: readonly PathUriLike[],
): string | null {
  if (documentUri.scheme === 'untitled' || allowedRoots.length === 0) {
    return null;
  }
  const cleanRelative = extractCleanRelativePath(rawRelativePath);
  if (cleanRelative === null) {
    return null;
  }
  const docSegments = normalizePathSegments(documentUri.path);
  if (docSegments === null || docSegments.length === 0) {
    return null;
  }
  const stack = docSegments.slice(0, -1);
  for (const part of cleanRelative.replaceAll('\\', '/').split('/')) {
    if (!pushSegment(stack, part)) {
      return null;
    }
  }
  const resolvedPath = `/${stack.join('/')}`;
  const candidate: PathUriLike = {
    scheme: documentUri.scheme,
    authority: documentUri.authority,
    path: resolvedPath,
  };
  return allowedRoots.some((root) => isUriWithinRoot(candidate, root)) ? resolvedPath : null;
}
