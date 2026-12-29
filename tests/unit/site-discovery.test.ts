import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_DISCOVERY_MAX_PAGES,
  discoverSitePages,
  isSameOriginUrl,
  extractSameOriginLinks,
  parseSitemapLocs,
  type DiscoveryFetcher
} from '../../src/core/site-discovery.js';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Unit coverage for the Increment 2 discovery module (zf-hdz-405cf3ae): a fake
// fetcher drives everything — no browser, no network. Mirrors the spec's
// step-2 matrix plus the review-round findings (cap counts the FULL audit set
// including seeds; parseSitemapLocs wraps the parse in try/catch; multi-seed
// sitemap union).

/** Build a fake DiscoveryFetcher backed by in-memory HTML/sitemap maps. */
function makeFetcher(opts: {
  html?: Record<string, string | null>;
  sitemap?: Record<string, string | null>;
}): DiscoveryFetcher & { htmlCalls: string[]; sitemapCalls: string[] } {
  const htmlCalls: string[] = [];
  const sitemapCalls: string[] = [];
  return {
    htmlCalls,
    sitemapCalls,
    fetchHtml: vi.fn(async (url: string): Promise<string | null> => {
      htmlCalls.push(url);
      return opts.html ? (opts.html[url] ?? null) : null;
    }),
    fetchSitemap: vi.fn(async (url: string): Promise<string | null> => {
      sitemapCalls.push(url);
      return opts.sitemap ? (opts.sitemap[url] ?? null) : null;
    })
  };
}

const origins = ['http://a.test'];

describe('isSameOriginUrl — same-origin guard matrix', () => {
  it('accepts exact protocol+host matches (http and https)', () => {
    expect(isSameOriginUrl('http://a.test/x', origins)).toBe(true);
    expect(isSameOriginUrl('https://a.test/x', ['https://a.test'])).toBe(true);
  });

  it('rejects an http/https protocol mismatch', () => {
    expect(isSameOriginUrl('https://a.test/x', origins)).toBe(false); // seed is http
    expect(isSameOriginUrl('http://a.test/x', ['https://a.test'])).toBe(false); // seed is https
  });

  it('rejects a subdomain (host must match exactly)', () => {
    expect(isSameOriginUrl('http://sub.a.test/x', origins)).toBe(false);
    expect(isSameOriginUrl('http://a.test.evil.com/x', origins)).toBe(false);
  });

  it('rejects a port mismatch (host includes the port)', () => {
    expect(isSameOriginUrl('http://a.test:8080/x', origins)).toBe(false);
    expect(isSameOriginUrl('http://a.test:8080/x', ['http://a.test:8080'])).toBe(true);
  });

  it('rejects non-http(s) schemes: mailto, tel, javascript, data, ftp', () => {
    for (const url of [
      'mailto:x@a.test',
      'tel:+1234567890',
      'javascript:void(0)',
      'data:text/html,hi',
      'ftp://a.test/x'
    ]) {
      expect(isSameOriginUrl(url, origins)).toBe(false);
    }
  });

  it('rejects unparseable URLs', () => {
    expect(isSameOriginUrl('not a url', origins)).toBe(false);
    expect(isSameOriginUrl('', origins)).toBe(false);
  });

  it('matches ANY seed origin (multi-seed union semantics)', () => {
    const multi = ['http://a.test', 'http://b.test'];
    expect(isSameOriginUrl('http://b.test/x', multi)).toBe(true);
    expect(isSameOriginUrl('http://c.test/x', multi)).toBe(false);
  });
});

describe('extractSameOriginLinks — regex link extraction', () => {
  it('resolves relative hrefs against the page URL', () => {
    const html = '<a href="/about">About</a><a href="pricing">Pricing</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual([
      'http://a.test/about',
      'http://a.test/pricing'
    ]);
  });

  it('handles double-quoted, single-quoted, and unquoted href values', () => {
    const html = '<a href="/d">d</a><a href=\'/s\'>s</a><a href=/u>u</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual([
      'http://a.test/d',
      'http://a.test/s',
      'http://a.test/u'
    ]);
  });

  it('excludes absolute cross-origin http(s) links', () => {
    const html = '<a href="http://b.test/x">b</a><a href="http://a.test/keep">keep</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual(['http://a.test/keep']);
  });

  it('excludes non-http(s) schemes (mailto/tel/javascript/data)', () => {
    const html =
      '<a href="mailto:x@a.test">m</a><a href="tel:123">t</a>' +
      '<a href="javascript:void(0)">j</a><a href="data:text/html,d">da</a>' +
      '<a href="/ok">ok</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual(['http://a.test/ok']);
  });

  it('strips the fragment (dedup key) but preserves query and path verbatim', () => {
    const html = '<a href="/page#section">x</a><a href="/page?query=1#top">y</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual([
      'http://a.test/page',
      'http://a.test/page?query=1'
    ]);
  });

  it('dedups repeated hrefs within a page, in document order', () => {
    const html = '<a href="/x">1</a><a href="/x">2</a><a href="/x#frag">3</a><a href="/y">4</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual(['http://a.test/x', 'http://a.test/y']);
  });

  it('skips malformed hrefs silently', () => {
    const html = '<a href="http://%zz">bad</a><a href="http://a.test/good">good</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual(['http://a.test/good']);
  });

  it('drops empty and fragment-only hrefs (they resolve to the current page)', () => {
    // Empty href -> skipped; fragment-only '#top' resolves to the page itself
    // (fragment stripped) which is same-origin but is the current page — it is
    // returned here and dropped later by the BFS visited set, not by this fn.
    const html = '<a href="">empty</a><a href="#top">frag</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/page', origins)).toEqual(['http://a.test/page']);
  });

  it('keeps /a and /a/ as distinct pages (no trailing-slash merge)', () => {
    const html = '<a href="/a">1</a><a href="/a/">2</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual(['http://a.test/a', 'http://a.test/a/']);
  });

  it('does not match href inside data-href: the genuine href is still extracted (review round 1, Defect 2)', () => {
    // `\bhref` would fire inside `data-href` (word boundary between '-' and
    // 'h'), hijacking the match AND dropping the real href. `\shref` (a
    // required whitespace) kills the data-href match while every valid
    // attribute form keeps working.
    const html = '<a data-href="/secret" href="/real">x</a>';
    expect(extractSameOriginLinks(html, 'http://a.test/', origins)).toEqual(['http://a.test/real']);
  });
});

describe('parseSitemapLocs — urlset-only parsing', () => {
  it('parses a single <loc>', () => {
    expect(parseSitemapLocs('<urlset><url><loc>http://a.com/only</loc></url></urlset>')).toEqual(['http://a.com/only']);
  });

  it('parses multiple <loc>s in document order', () => {
    const xml = '<urlset><url><loc>http://a.com/1</loc></url><url><loc>http://a.com/2</loc></url></urlset>';
    expect(parseSitemapLocs(xml)).toEqual(['http://a.com/1', 'http://a.com/2']);
  });

  it('trims whitespace around each <loc>', () => {
    const xml = '<urlset><url><loc>  http://a.com/1  </loc></url></urlset>';
    expect(parseSitemapLocs(xml)).toEqual(['http://a.com/1']);
  });

  it('handles the real-world namespaced urlset (xmlns keeps urlset as root)', () => {
    const xml =
      '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<url><loc>http://a.com/1</loc></url><url><loc>http://a.com/2</loc></url></urlset>';
    expect(parseSitemapLocs(xml)).toEqual(['http://a.com/1', 'http://a.com/2']);
  });

  it('returns [] for a <sitemapindex> root (not a urlset)', () => {
    const xml = '<sitemapindex><sitemap><loc>http://a.com/s1.xml</loc></sitemap></sitemapindex>';
    expect(parseSitemapLocs(xml)).toEqual([]);
  });

  it('returns [] for malformed / garbage / HTML / empty input (try-catch + root guard)', () => {
    for (const xml of [
      '<urlset><url>', // unclosed
      'not xml at all {{{',
      '<!DOCTYPE html><html><body>404</body></html>',
      '',
      '<urlset></urlset>'
    ]) {
      expect(parseSitemapLocs(xml)).toEqual([]);
    }
  });

  it('skips <url> entries with no <loc> or a non-string loc', () => {
    expect(parseSitemapLocs('<urlset><url><other>x</other></url></urlset>')).toEqual([]);
  });
});

describe('discoverSitePages — sitemap-first, BFS fallback', () => {
  it('uses the sitemap when usable and NEVER calls fetchHtml (AC2)', async () => {
    const fetcher = makeFetcher({
      sitemap: {
        'http://a.test/sitemap.xml':
          '<urlset><url><loc>http://a.test/p1</loc></url><url><loc>http://a.test/p2</loc></url></urlset>'
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 2, fetcher });
    expect(result.source).toBe('sitemap');
    // seeds first, then same-origin locs (deduped)
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1', 'http://a.test/p2']);
    expect(result.capped).toBe(false);
    expect(fetcher.fetchHtml).not.toHaveBeenCalled();
    expect(fetcher.htmlCalls).toEqual([]);
  });

  it('keeps the seed first even when the sitemap does not list it', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': '<urlset><url><loc>http://a.test/p1</loc></url></urlset>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test/seed-only'], depth: 1, fetcher });
    expect(result.urls[0]).toBe('http://a.test/seed-only');
    expect(result.source).toBe('sitemap');
  });

  it('excludes cross-origin and non-http(s) locs from the sitemap audit set', async () => {
    const fetcher = makeFetcher({
      sitemap: {
        'http://a.test/sitemap.xml':
          '<urlset><url><loc>http://a.test/keep</loc></url>' +
          '<url><loc>http://b.test/drop</loc></url>' +
          '<url><loc>mailto:x@a.test</loc></url></urlset>'
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/keep']);
    expect(result.source).toBe('sitemap');
  });

  it('falls back to BFS when the sitemap is null (404 / network / timeout)', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': null },
      html: { 'http://a.test': '<a href="/p1">p1</a>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('crawl');
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1']);
  });

  it('falls back to BFS when the sitemap is unparseable', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': 'garbage {{{' },
      html: { 'http://a.test': '<a href="/p1">p1</a>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('crawl');
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1']);
  });

  it('falls back to BFS when the sitemap has zero same-origin locs', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': '<urlset><url><loc>http://b.test/x</loc></url></urlset>' },
      html: { 'http://a.test': '<a href="/p1">p1</a>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('crawl');
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1']);
  });

  it('unions same-origin locs from ALL usable seed sitemaps (multi-seed, review nit #3)', async () => {
    const fetcher = makeFetcher({
      sitemap: {
        'http://a.test/sitemap.xml': '<urlset><url><loc>http://a.test/a1</loc></url></urlset>',
        'http://b.test/sitemap.xml': '<urlset><url><loc>http://b.test/b1</loc></url></urlset>'
      }
    });
    const result = await discoverSitePages({
      seeds: ['http://a.test', 'http://b.test'],
      depth: 1,
      fetcher
    });
    expect(result.source).toBe('sitemap');
    // both seeds first (input order), then the unioned locs
    expect(result.urls).toEqual(['http://a.test', 'http://b.test', 'http://a.test/a1', 'http://b.test/b1']);
    // each unique origin's sitemap fetched once (a shared origin would dedupe)
    expect(fetcher.sitemapCalls).toEqual(['http://a.test/sitemap.xml', 'http://b.test/sitemap.xml']);
  });

  it('fetches a shared origin sitemap once when two seeds share it', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': '<urlset><url><loc>http://a.test/p</loc></url></urlset>' }
    });
    await discoverSitePages({ seeds: ['http://a.test', 'http://a.test'], depth: 1, fetcher });
    expect(fetcher.sitemapCalls).toEqual(['http://a.test/sitemap.xml']);
  });
});

describe('discoverSitePages — seed vs self-link dedup (review round 1, Defect 1)', () => {
  // new URL('http://a.test').href === 'http://a.test/': a raw-seed dedup set
  // misses the normalized self-link and audits the root twice. Both dedup sets
  // are now seeded with normKey(seed). Raw seeds stay stored/output verbatim.
  it('crawl: self-links to the seed (/ or absolute) audit the seed exactly once, no slashed twin', async () => {
    const fetcher = makeFetcher({
      html: { 'http://a.test': '<a href="/">home</a><a href="http://a.test">abs</a><a href="/p1">p1</a>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('crawl');
    // seed stored raw + first; both self-links normalize onto it -> skipped
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1']);
    expect(result.urls.filter(u => u === 'http://a.test' || u === 'http://a.test/')).toHaveLength(1);
  });

  it('sitemap: a loc normalizing onto a raw seed collapses to one entry', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': '<urlset><url><loc>http://a.test/</loc></url></urlset>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('sitemap');
    expect(result.urls).toEqual(['http://a.test']);
  });
});

describe('discoverSitePages — sitemap dedup keys go through normKey (single source of truth)', () => {
  // The sitemap phase and the candidate merge both derive the dedup key from
  // normKey — the module's ONE key function (Ponytail Rung 2 dedupe). A
  // fragment-variant loc must collapse onto its plain twin; a fragment-spelled
  // seed must collapse with the sitemap's plain loc. Stored URLs stay raw.
  it('sitemap phase: a fragment-variant loc collapses onto its plain twin', async () => {
    const fetcher = makeFetcher({
      sitemap: {
        'http://a.test/sitemap.xml':
          '<urlset><url><loc>http://a.test/p</loc></url><url><loc>http://a.test/p#top</loc></url></urlset>'
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('sitemap');
    // first spelling kept, stored raw; the #top twin dropped by sitemapSeen
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p']);
  });

  it('candidate merge: a fragment-spelled seed collapses with the plain sitemap loc', async () => {
    const fetcher = makeFetcher({
      sitemap: { 'http://a.test/sitemap.xml': '<urlset><url><loc>http://a.test/p</loc></url></urlset>' }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test/p#top'], depth: 1, fetcher });
    expect(result.source).toBe('sitemap');
    // seed stored verbatim (raw spelling); the plain loc is its normKey twin
    expect(result.urls).toEqual(['http://a.test/p#top']);
  });

  it('source guard: the inline normKey duplicates are gone (single source of truth)', () => {
    const src = readRepoFile('src/core/site-discovery.ts');
    expect(src).not.toContain('let key = loc');
    expect(src).not.toContain('new URL(loc)');
  });
});

describe('discoverSitePages — BFS depth semantics', () => {
  it('depth=1 audits the seed + direct links only (no expansion of links)', async () => {
    const fetcher = makeFetcher({
      html: {
        'http://a.test': '<a href="/p1">1</a><a href="/p2">2</a>',
        'http://a.test/p1': '<a href="/deep">should NOT be crawled at depth 1</a>'
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.source).toBe('crawl');
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1', 'http://a.test/p2']);
    // p1/p2 are at hop 1 == depth, so they are audited but NOT expanded — /deep
    // (which would be hop 2) is never discovered.
    expect(result.urls).not.toContain('http://a.test/deep');
    expect(fetcher.htmlCalls).toEqual(['http://a.test']);
  });

  it('depth=2 adds links-of-links (exact set)', async () => {
    const fetcher = makeFetcher({
      html: {
        'http://a.test': '<a href="/p1">1</a>',
        'http://a.test/p1': '<a href="/p2">2</a>'
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 2, fetcher });
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1', 'http://a.test/p2']);
  });

  it('pages at hop == depth are audited but NOT expanded', async () => {
    const fetcher = makeFetcher({
      html: {
        'http://a.test': '<a href="/p1">1</a>',
        'http://a.test/p1': '<a href="/p2">2</a>' // p1 is hop 1 == depth(1): audited, not expanded
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.urls).toEqual(['http://a.test', 'http://a.test/p1']);
    expect(fetcher.htmlCalls).not.toContain('http://a.test/p1');
  });

  it('skips a page whose fetchHtml fails mid-BFS and continues (URL stays in set)', async () => {
    const fetcher = makeFetcher({
      html: {
        'http://a.test': '<a href="/ok">ok</a><a href="/broken">broken</a>',
        'http://a.test/ok': '<a href="/from-ok">x</a>',
        'http://a.test/broken': null // fetch fails during discovery
      }
    });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 2, fetcher });
    // /broken is discovered (in the set) but its links are skipped; /from-ok comes from /ok
    expect(result.urls).toContain('http://a.test/broken');
    expect(result.urls).toContain('http://a.test/from-ok');
    expect(result.source).toBe('crawl');
  });

  it('is deterministic: same seeds + fetcher responses -> identical order', async () => {
    const html = { 'http://a.test': '<a href="/b">b</a><a href="/a">a</a>' };
    const r1 = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher: makeFetcher({ html }) });
    const r2 = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher: makeFetcher({ html }) });
    expect(r1.urls).toEqual(r2.urls);
  });
});

describe('discoverSitePages — cap (DEFAULT_DISCOVERY_MAX_PAGES counts the FULL set incl. seeds)', () => {
  it('30 candidate links + 1 seed -> 25 urls, capped: true (review nit #1)', async () => {
    // Build a root page linking to 30 same-origin pages.
    const links = Array.from({ length: 30 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
    const fetcher = makeFetcher({ html: { 'http://a.test': links } });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(DEFAULT_DISCOVERY_MAX_PAGES).toBe(25);
    // FULL audit set (1 seed + 24 discovered) = 25, NOT 26 (a discovered-only cap).
    expect(result.urls).toHaveLength(25);
    expect(result.urls[0]).toBe('http://a.test'); // seed first
    expect(result.capped).toBe(true);
  });

  it('a graph under the cap is NOT capped', async () => {
    const links = Array.from({ length: 10 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
    const fetcher = makeFetcher({ html: { 'http://a.test': links } });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.urls).toHaveLength(11); // 1 seed + 10 links
    expect(result.capped).toBe(false);
  });

  it('a set that is EXACTLY full with no further candidates is NOT capped', async () => {
    // 1 seed + exactly 24 links = 25 = cap, but no 26th candidate exists.
    const links = Array.from({ length: 24 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
    const fetcher = makeFetcher({ html: { 'http://a.test': links } });
    const result = await discoverSitePages({ seeds: ['http://a.test'], depth: 1, fetcher });
    expect(result.urls).toHaveLength(25);
    expect(result.capped).toBe(false);
  });

  it('honors an injected maxPages smaller than the default', async () => {
    const links = Array.from({ length: 10 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
    const fetcher = makeFetcher({ html: { 'http://a.test': links } });
    const result = await discoverSitePages({
      seeds: ['http://a.test'],
      depth: 1,
      maxPages: 5,
      fetcher
    });
    expect(result.urls).toHaveLength(5);
    expect(result.capped).toBe(true);
  });
});

describe('site-discovery is internal surface (not in the package barrel)', () => {
  it('src/index.ts does not re-export site-discovery (provider-math precedent)', () => {
    expect(readRepoFile('src/index.ts')).not.toContain('site-discovery');
  });
});
