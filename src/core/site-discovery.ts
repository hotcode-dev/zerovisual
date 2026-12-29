import { XMLParser } from 'fast-xml-parser';

/**
 * Site-wide page discovery for `design-qa --crawl` (Increment 2).
 *
 * Pure discovery logic: no browser, no network of its own. All I/O goes through
 * the injected {@link DiscoveryFetcher} port so the module is fully unit-testable
 * with a fake fetcher (no Playwright, no HTTP). Internal surface — intentionally
 * NOT re-exported from the `src/index.ts` barrel (same precedent as
 * `provider-math.ts`) to keep the published npm API minimal.
 *
 * Algorithm (sitemap-first, bounded BFS fallback):
 *  1. Seeds (the parsed `--url` targets) are ALWAYS in the audit set, first.
 *  2. Sitemap phase: for each unique seed origin, fetch `<origin>/sitemap.xml`.
 *     Only `<urlset><url><loc>` counts; same-origin locs from EVERY usable seed
 *     sitemap are unioned (a shared origin is fetched once — origins are deduped).
 *     If the union yields >=1 same-origin loc, that is the audit set (BFS skipped).
 *  3. Crawl phase (BFS): otherwise collect same-origin `a[href]` links from each
 *     page up to `depth` hops. Pages at hop == depth are audited but not expanded.
 *  4. Cap: the FULL audit set (seeds + discovered) is bounded by `maxPages`
 *     (default {@link DEFAULT_DISCOVERY_MAX_PAGES}); `capped` is true iff the
 *     candidate set exceeded the cap at stop time.
 */

/** Hard bound on the size of the audit set (seeds + discovered pages). */
export const DEFAULT_DISCOVERY_MAX_PAGES = 25;

/** How the audit set was produced: from a sitemap, or from a bounded crawl. */
export type DiscoverySource = 'sitemap' | 'crawl';

/**
 * I/O port for discovery. The production implementation renders pages through the
 * already-launched Playwright browser (so client-side-rendered link graphs are
 * crawlable) and fetches sitemaps with Node's global `fetch`. Tests inject a fake.
 */
export interface DiscoveryFetcher {
  /** Rendered HTML for a page, or null on any failure (skip, never throw). */
  fetchHtml(url: string): Promise<string | null>;
  /** Raw sitemap.xml body, or null on any failure (404, network, timeout). */
  fetchSitemap(url: string): Promise<string | null>;
}

/** The discovered audit set plus provenance metadata (stdout-only, never persisted). */
export interface DiscoveryResult {
  urls: string[];
  source: DiscoverySource;
  capped: boolean;
}

export interface DiscoverSitePagesOptions {
  /** Seed URLs (the parsed `--url` targets). Always audited, first, in input order. */
  seeds: string[];
  /** Link hops from the seeds; seed = hop 0; pages at hop == depth are audited, not expanded. */
  depth: number;
  /** Audit-set bound; defaults to {@link DEFAULT_DISCOVERY_MAX_PAGES}. Injectable for tests. */
  maxPages?: number;
  fetcher: DiscoveryFetcher;
}

/**
 * Normalized dedup key for a URL: parse + strip fragment + `.href` (which adds
 * the trailing slash a bare origin needs: `new URL('http://a.test').href ===
 * 'http://a.test/'`). Dedup sets MUST be keyed by this on BOTH sides — raw seed
 * strings would miss the normalized self-link `'/' -> 'http://a.test/'` and
 * double-audit the root (review round 1, Defect 1). Unparseable URLs keep
 * their raw string as the key.
 */
function normKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

/** Origin (`scheme://host[:port]`, path dropped) of an absolute URL, or null if unparseable. */
function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/**
 * True when `url` is a same-origin http(s) URL matching ANY seed origin (union
 * semantics). `mailto:`, `tel:`, `javascript:`, `data:`, and other non-http(s)
 * schemes — plus cross-origin http(s) — are never same-origin.
 */
export function isSameOriginUrl(url: string, seedOrigins: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const origin = `${parsed.protocol}//${parsed.host}`;
  return seedOrigins.includes(origin);
}

/**
 * Extract same-origin link targets from rendered HTML, in document order.
 *
 * Regex over `<a ... href=...>` attributes (double-quoted, single-quoted, and
 * unquoted values) — no HTML-parser dependency. Each href is resolved against
 * `pageUrl`, normalized by stripping the fragment (the dedup key; query and path
 * are preserved verbatim), filtered to same-origin http(s), and deduplicated.
 * Empty/fragment-only hrefs resolve to the current page and drop out via dedup.
 * Malformed hrefs (unparseable after resolution) are skipped.
 */
export function extractSameOriginLinks(html: string, pageUrl: string, seedOrigins: string[]): string[] {
  // `\shref` (not `\bhref`): HTML attributes are whitespace-separated, so a
  // required space keeps every valid form working (`<a\n href=…>`, quoted/
  // unquoted) while `\b` would also fire inside `data-href` — hijacking the
  // match and dropping the genuine href (review round 1, Defect 2).
  const hrefRe = /<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s">]+))/gi;
  const out: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = hrefRe.exec(html)) !== null) {
    // Exactly one of the three alternatives captures; pick the first non-undefined.
    const rawHref = match[1] ?? match[2] ?? match[3];
    if (rawHref == null) continue;
    const trimmed = rawHref.trim();
    if (!trimmed) continue; // empty href -> resolves to current page, dropped by dedup
    let resolved: URL;
    try {
      resolved = new URL(trimmed, pageUrl);
    } catch {
      continue; // malformed href: skip silently
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue; // mailto:/tel:/javascript:/data:
    if (!seedOrigins.includes(`${resolved.protocol}//${resolved.host}`)) continue; // cross-origin
    resolved.hash = ''; // fragment-stripped normalization (dedup key)
    const key = resolved.href;
    if (seen.has(key)) continue; // dedup within this page
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * Parse `<loc>` URLs from a sitemap.xml body.
 *
 * Only a `<urlset>` root counts; `<sitemapindex>` (or any non-urlset root,
 * including HTML error pages and garbage) yields `[]`. Both fast-xml-parser's
 * single-object and array shapes for `<url>` are normalized. Each `<loc>` is
 * trimmed; non-string locs are skipped. `XMLParser.parse` is wrapped in
 * try/catch so malformed XML degrades to `[]` (BFS fallback) rather than throwing
 * — a missing/unusable sitemap NEVER hard-fails the run.
 */
export function parseSitemapLocs(xml: string): string[] {
  let parsed: unknown;
  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      trimValues: true
    });
    parsed = parser.parse(xml);
  } catch {
    return []; // malformed XML -> not usable -> BFS fallback
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const urlset = (parsed as Record<string, unknown>).urlset;
  if (!urlset || typeof urlset !== 'object') return []; // index / html / garbage / empty
  const urls = (urlset as Record<string, unknown>).url;
  if (urls == null) return [];
  const entries = Array.isArray(urls) ? urls : [urls];
  const locs: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const loc = (entry as Record<string, unknown>).loc;
    if (typeof loc !== 'string') continue;
    const trimmed = loc.trim();
    if (trimmed) locs.push(trimmed);
  }
  return locs;
}

/**
 * Discover the site-wide audit set: sitemap-first, bounded same-origin BFS
 * fallback. Deterministic: same seeds + fetcher responses -> identical `urls`
 * order. Seeds are always present, first, even when the sitemap does not list
 * them. Discovery-phase fetch failures are skipped silently (the URL stays in the
 * set if already discovered; the audit loop's loud-fail contract then applies).
 */
export async function discoverSitePages(opts: DiscoverSitePagesOptions): Promise<DiscoveryResult> {
  const { seeds, depth, fetcher } = opts;
  const maxPages = opts.maxPages ?? DEFAULT_DISCOVERY_MAX_PAGES;

  // Deduped, order-preserving seed list (seeds are always audited, first).
  // Dedup key is normKey (normalized) so two raw seed spellings of the same
  // page ('http://a.test' vs 'http://a.test/') collapse — the first spelling is
  // kept and stored verbatim (review round 1, Defect 1: the audit set must
  // never contain the same page under two keys).
  const seedList: string[] = [];
  const seedSeen = new Set<string>();
  for (const seed of seeds) {
    const key = normKey(seed);
    if (!seedSeen.has(key)) {
      seedSeen.add(key);
      seedList.push(seed);
    }
  }

  // Unique seed origins for the same-origin guard + sitemap phase (a shared
  // origin is fetched once; union semantics across all seed sitemaps).
  const seedOrigins: string[] = [];
  for (const seed of seedList) {
    const origin = originOf(seed);
    if (origin && !seedOrigins.includes(origin)) seedOrigins.push(origin);
  }

  // --- Sitemap phase: union same-origin locs from EVERY usable seed sitemap. ---
  const sitemapLocs: string[] = [];
  const sitemapSeen = new Set<string>();
  for (const origin of seedOrigins) {
    const xml = await fetcher.fetchSitemap(`${origin}/sitemap.xml`);
    if (xml == null) continue; // 404 / network error / timeout -> skip this origin
    for (const loc of parseSitemapLocs(xml)) {
      if (!isSameOriginUrl(loc, seedOrigins)) continue; // cross-origin / non-http(s) loc
      // Normalize the dedup key (fragment-stripped) without altering the stored URL.
      let key = loc;
      try {
        const u = new URL(loc);
        u.hash = '';
        key = u.href;
      } catch {
        /* keep loc as-is if unparseable; isSameOriginUrl already passed */
      }
      if (sitemapSeen.has(key)) continue;
      sitemapSeen.add(key);
      sitemapLocs.push(loc);
    }
  }

  if (sitemapLocs.length > 0) {
    // Audit set = seeds ∪ same-origin locs (deduped, seed-first). Both sides of
    // the dedup are normKey'd: a raw seed 'http://a.test' must match the sitemap
    // loc 'http://a.test/' (review round 1, Defect 1). Raw strings stay stored.
    const candidates: string[] = [...seedList];
    const candidateSeen = new Set(seeds.map(normKey));
    for (const loc of sitemapLocs) {
      let key = loc;
      try {
        const u = new URL(loc);
        u.hash = '';
        key = u.href;
      } catch {
        /* keep as-is */
      }
      if (candidateSeen.has(key)) continue; // seed already present (or dup loc)
      candidateSeen.add(key);
      candidates.push(loc);
    }
    return finalize(candidates, 'sitemap', maxPages);
  }

  // --- Crawl phase (BFS): seeds at hop 0; expand while hop < depth. ---
  // visited is seeded with normKey'd seeds: discovered links are normKey'd too,
  // so a self-link ('/' or an absolute seed self-link) collapsing to the seed's
  // normalized form is correctly skipped (review round 1, Defect 1).
  const visited = new Set<string>(seedList.map(normKey));
  const auditSet: string[] = [...seedList];
  let frontier = [...seedList];

  for (let hop = 0; hop < depth; hop++) {
    if (frontier.length === 0) break;
    const next: string[] = [];
    // overflow: a NEW same-origin candidate was rejected because the audit set
    // was already full. `capped` is true iff such a candidate existed at stop
    // time — a set that is exactly full with no further candidates is NOT capped.
    let overflow = false;
    for (const pageUrl of frontier) {
      if (auditSet.length >= maxPages) {
        // Expansion stops once the cap is reached (spec contract #6): remaining
        // frontier pages in this hop are not fetched.
        break;
      }
      const html = await fetcher.fetchHtml(pageUrl);
      if (html == null) continue; // discovery-phase fetch failure: skip, continue
      for (const link of extractSameOriginLinks(html, pageUrl, seedOrigins)) {
        if (visited.has(link)) continue;
        visited.add(link);
        if (auditSet.length >= maxPages) {
          overflow = true; // candidate exceeded the cap at stop time; do not enqueue
          continue;
        }
        auditSet.push(link);
        next.push(link);
      }
    }
    if (overflow) {
      return finalize(auditSet, 'crawl', maxPages, true);
    }
    frontier = next;
  }

  return finalize(auditSet, 'crawl', maxPages);
}

/**
 * Apply the audit-set cap: seeds-first ordering is already established by the
 * callers; here we truncate to `maxPages` and set `capped` iff the candidate set
 * exceeded the cap. The cap counts the FULL audit set including seeds (so a
 * 30-candidate graph with 1 seed yields 25 urls, not 26).
 */
function finalize(candidates: string[], source: DiscoverySource, maxPages: number, preCapped = false): DiscoveryResult {
  const capped = preCapped || candidates.length > maxPages;
  return { urls: candidates.slice(0, maxPages), source, capped };
}
