import { describe, expect, it } from 'vitest';
import {
  isUriWithinRoot,
  normalizePathSegments,
  resolveRelativePathWithinRoots,
  type PathUriLike,
} from './path-boundary.ts';

const docUri: PathUriLike = {
  scheme: 'file',
  authority: '',
  path: '/Users/me/repo/docs/guide.md',
};
const docDir: PathUriLike = {
  scheme: 'file',
  authority: '',
  path: '/Users/me/repo/docs',
};
const workspaceRoot: PathUriLike = {
  scheme: 'file',
  authority: '',
  path: '/Users/me/repo',
};

describe('normalizePathSegments', () => {
  it('resolves dots and rejects traversal above root or drive letter', () => {
    expect(normalizePathSegments('/a/./b/../c')).toEqual(['a', 'c']);
    expect(normalizePathSegments('/a/../../b')).toBeNull();
    expect(normalizePathSegments('/C:/repo/../other')).toEqual(['C:', 'other']);
    expect(normalizePathSegments('/C:/repo/../../other')).toBeNull();
    expect(normalizePathSegments('/C:/repo/docs/../assets/a.png')).toEqual([
      'C:',
      'repo',
      'assets',
      'a.png',
    ]);
  });
});

describe('isUriWithinRoot', () => {
  it('compares by path segments rather than string prefix', () => {
    expect(
      isUriWithinRoot(
        { scheme: 'file', authority: '', path: '/Users/me/repo/assets/a.png' },
        workspaceRoot,
      ),
    ).toBe(true);
    expect(
      isUriWithinRoot(
        { scheme: 'file', authority: '', path: '/Users/me/repo-evil/assets/a.png' },
        workspaceRoot,
      ),
    ).toBe(false);
    expect(
      isUriWithinRoot(
        { scheme: 'https', authority: '', path: '/Users/me/repo/assets/a.png' },
        workspaceRoot,
      ),
    ).toBe(false);
    expect(
      isUriWithinRoot(
        { scheme: 'file', authority: 'remote', path: '/Users/me/repo/assets/a.png' },
        workspaceRoot,
      ),
    ).toBe(false);
  });

  it('matches Windows drive letters case-insensitively', () => {
    expect(
      isUriWithinRoot(
        { scheme: 'file', authority: '', path: '/c:/repo/docs/a.md' },
        { scheme: 'file', authority: '', path: '/C:/repo' },
      ),
    ).toBe(true);
    expect(
      isUriWithinRoot(
        { scheme: 'file', authority: '', path: '/d:/repo/docs/a.md' },
        { scheme: 'file', authority: '', path: '/C:/repo' },
      ),
    ).toBe(false);
  });
});

describe('resolveRelativePathWithinRoots', () => {
  const workspaceRoots = [docDir, workspaceRoot];

  it('allows same directory and subdirectory paths', () => {
    expect(resolveRelativePathWithinRoots(docUri, './a.png', workspaceRoots)).toBe(
      '/Users/me/repo/docs/a.png',
    );
    expect(resolveRelativePathWithinRoots(docUri, 'a.png', workspaceRoots)).toBe(
      '/Users/me/repo/docs/a.png',
    );
    expect(resolveRelativePathWithinRoots(docUri, './sibling.md#intro', workspaceRoots)).toBe(
      '/Users/me/repo/docs/sibling.md',
    );
    expect(resolveRelativePathWithinRoots(docUri, 'images/sub/a.png?v=1', workspaceRoots)).toBe(
      '/Users/me/repo/docs/images/sub/a.png',
    );
  });

  it('allows parent traversal staying inside workspace root', () => {
    expect(resolveRelativePathWithinRoots(docUri, '../assets/a.png', workspaceRoots)).toBe(
      '/Users/me/repo/assets/a.png',
    );
    expect(resolveRelativePathWithinRoots(docUri, '../other/guide.md', workspaceRoots)).toBe(
      '/Users/me/repo/other/guide.md',
    );
  });

  it('rejects traversal escaping workspace root, encoded traversal, backslashes, and prefix collisions', () => {
    expect(
      resolveRelativePathWithinRoots(docUri, '../../outside/a.png', workspaceRoots),
    ).toBeNull();
    expect(
      resolveRelativePathWithinRoots(docUri, '%2e%2e/%2e%2e/outside/a.png', workspaceRoots),
    ).toBeNull();
    expect(
      resolveRelativePathWithinRoots(docUri, '..\\..\\outside\\a.png', workspaceRoots),
    ).toBeNull();
    expect(
      resolveRelativePathWithinRoots(docUri, '../../repo-evil/a.png', workspaceRoots),
    ).toBeNull();
  });

  it('restricts parent traversal when no workspace root is present', () => {
    const docOnlyRoots = [docDir];
    expect(resolveRelativePathWithinRoots(docUri, './a.png', docOnlyRoots)).toBe(
      '/Users/me/repo/docs/a.png',
    );
    expect(resolveRelativePathWithinRoots(docUri, 'sub/a.png', docOnlyRoots)).toBe(
      '/Users/me/repo/docs/sub/a.png',
    );
    expect(resolveRelativePathWithinRoots(docUri, '../assets/a.png', docOnlyRoots)).toBeNull();
  });

  it('rejects untitled documents, empty roots, absolute paths, and null bytes', () => {
    const untitled: PathUriLike = { scheme: 'untitled', authority: '', path: 'Untitled-1' };
    expect(resolveRelativePathWithinRoots(untitled, './a.png', workspaceRoots)).toBeNull();
    expect(resolveRelativePathWithinRoots(docUri, './a.png', [])).toBeNull();
    expect(resolveRelativePathWithinRoots(docUri, '/etc/passwd', workspaceRoots)).toBeNull();
    expect(resolveRelativePathWithinRoots(docUri, './a\0.png', workspaceRoots)).toBeNull();
    expect(resolveRelativePathWithinRoots(docUri, '', workspaceRoots)).toBeNull();
  });

  it('handles Windows drive paths safely', () => {
    const winDoc: PathUriLike = { scheme: 'file', authority: '', path: '/c:/repo/docs/a.md' };
    const winDocDir: PathUriLike = { scheme: 'file', authority: '', path: '/C:/repo/docs' };
    const winRoot: PathUriLike = { scheme: 'file', authority: '', path: '/C:/repo' };
    expect(resolveRelativePathWithinRoots(winDoc, '../assets/img.png', [winDocDir, winRoot])).toBe(
      '/c:/repo/assets/img.png',
    );
    expect(
      resolveRelativePathWithinRoots(winDoc, '../../outside/img.png', [winDocDir, winRoot]),
    ).toBeNull();
  });
});
