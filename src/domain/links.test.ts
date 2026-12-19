import { describe, expect, it } from 'vitest';
import { classifyLink, createHeadingSlugger, slugifyHeading } from './links.ts';

describe('slugifyHeading', () => {
  it('normalizes ASCII, punctuation, and Unicode headings', () => {
    expect(slugifyHeading('  Hello, World!  ')).toBe('hello-world');
    expect(slugifyHeading('Section 1: Overview & Goals')).toBe('section-1-overview-goals');
    expect(slugifyHeading('中文 标题 测试')).toBe('中文-标题-测试');
    expect(slugifyHeading('foo_bar---baz')).toBe('foo_bar-baz');
  });

  it('falls back to section when no usable characters remain', () => {
    expect(slugifyHeading('!!!')).toBe('section');
    expect(slugifyHeading('   ')).toBe('section');
  });
});

describe('createHeadingSlugger', () => {
  it('deduplicates repeated headings without colliding with explicit suffixes', () => {
    const slugger = createHeadingSlugger();
    expect(slugger.next('Setup')).toBe('setup');
    expect(slugger.next('Setup-1')).toBe('setup-1');
    expect(slugger.next('Setup')).toBe('setup-2');
    expect(slugger.next('Setup')).toBe('setup-3');
  });
});

describe('classifyLink', () => {
  it('classifies in-document fragments and decodes URI components safely', () => {
    expect(classifyLink('#intro')).toEqual({ kind: 'fragment', fragment: 'intro' });
    expect(classifyLink('#%E4%B8%AD%E6%96%87')).toEqual({ kind: 'fragment', fragment: '中文' });
    expect(classifyLink('#%E0%A4%A')).toEqual({ kind: 'fragment', fragment: '%E0%A4%A' });
    expect(classifyLink('#')).toEqual({ kind: 'ignored' });
  });

  it('classifies relative markdown links with optional query and fragment', () => {
    expect(classifyLink('./guide.md')).toEqual({
      kind: 'markdown',
      path: './guide.md',
      fragment: null,
    });
    expect(classifyLink('../docs/README.MARKDOWN?raw=1#install')).toEqual({
      kind: 'markdown',
      path: '../docs/README.MARKDOWN',
      fragment: 'install',
    });
  });

  it('classifies allowed external links and rejects unsafe schemes', () => {
    expect(classifyLink('https://example.com/a')).toEqual({
      kind: 'external',
      href: 'https://example.com/a',
    });
    expect(classifyLink('http://example.com')).toEqual({
      kind: 'external',
      href: 'http://example.com',
    });
    expect(classifyLink('mailto:dev@example.com')).toEqual({
      kind: 'external',
      href: 'mailto:dev@example.com',
    });
    expect(classifyLink('javascript:alert(1)')).toEqual({ kind: 'ignored' });
    expect(classifyLink('data:text/html,hi')).toEqual({ kind: 'ignored' });
    expect(classifyLink('//example.com/path')).toEqual({ kind: 'ignored' });
    expect(classifyLink('   ')).toEqual({ kind: 'ignored' });
  });

  it('classifies non-markdown local links', () => {
    expect(classifyLink('./notes.txt#top')).toEqual({
      kind: 'otherLocal',
      path: './notes.txt',
      fragment: 'top',
    });
    expect(classifyLink('?foo=bar#section')).toEqual({
      kind: 'fragment',
      fragment: 'section',
    });
    expect(classifyLink('?foo=bar')).toEqual({ kind: 'ignored' });
  });
});
