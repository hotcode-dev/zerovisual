import { describe, it, expect } from 'vitest';
import { normKey, originOf } from '../../src/core/url-keys.js';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Unit coverage for the extracted URL-key helpers (Ponytail Rung 2 dedupe of
// the byte-identical normKey/originOf mirrors in site-discovery.ts and
// baseline.ts): the normalized-key contract itself, plus source guards that
// the inline copies are gone and the module stays internal (not in the barrel).

describe('url-keys — normKey normalized dedup contract', () => {
  it('collapses raw spellings of one URL onto the same key', () => {
    // 'http://a.test' vs 'http://a.test/': the trailing slash a bare origin
    // needs — both sides of a dedup set must never diverge on it.
    expect(normKey('http://a.test')).toBe('http://a.test/');
    expect(normKey('http://a.test/')).toBe('http://a.test/');
    expect(normKey('http://a.test')).toBe(normKey('http://a.test/'));
  });

  it('strips the fragment but preserves path and query', () => {
    expect(normKey('http://a.test/p#top')).toBe('http://a.test/p');
    expect(normKey('http://a.test/p?x=1#top')).toBe('http://a.test/p?x=1');
    expect(normKey('http://a.test/p#top')).toBe(normKey('http://a.test/p'));
  });

  it('keeps unparseable URLs as the raw string key', () => {
    expect(normKey('not a url')).toBe('not a url');
  });
});

describe('url-keys — originOf', () => {
  it('drops path and query, keeps scheme://host[:port]', () => {
    expect(originOf('http://a.test/p?x=1')).toBe('http://a.test');
    expect(originOf('https://a.test:8443/p')).toBe('https://a.test:8443');
  });

  it('returns null for unparseable URLs', () => {
    expect(originOf('not a url')).toBeNull();
  });
});

describe('url-keys — single source of truth (Ponytail Rung 2)', () => {
  const baselineSrc = readRepoFile('src/core/baseline.ts');
  const discoverySrc = readRepoFile('src/core/site-discovery.ts');

  it('both consumers import normKey/originOf from url-keys.js', () => {
    expect(baselineSrc).toContain("import { normKey, originOf } from './url-keys.js';");
    expect(discoverySrc).toContain("import { normKey, originOf } from './url-keys.js';");
  });

  it('neither consumer defines the helpers inline anymore', () => {
    for (const src of [baselineSrc, discoverySrc]) {
      expect(src).not.toContain('function normKey');
      expect(src).not.toContain('function originOf');
    }
  });

  it('the stale "Keep them in sync" drift-hazard docblock is gone from baseline.ts', () => {
    expect(baselineSrc).not.toContain('Keep them in sync');
  });

  it('url-keys stays internal: NOT re-exported from the src/index.ts barrel', () => {
    expect(readRepoFile('src/index.ts')).not.toContain('url-keys');
  });
});
