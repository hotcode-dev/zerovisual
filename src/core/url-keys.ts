/**
 * Shared URL normalization helpers — the single source of truth for the
 * normalized page keys used by BOTH `site-discovery.ts` (crawl dedup) and
 * `baseline.ts` (`--compare` baseline matching). The two modules must produce
 * identical normalized keys or baseline matching silently diverges from crawl
 * dedup, so the helpers live here instead of being mirrored inline.
 *
 * Internal surface — intentionally NOT re-exported from the `src/index.ts`
 * barrel (same precedent as `site-discovery.ts` / `baseline.ts`) to keep the
 * published npm API minimal.
 */

/**
 * Normalized dedup key for a URL: parse + strip fragment + `.href` (which adds
 * the trailing slash a bare origin needs: `new URL('http://a.test').href ===
 * 'http://a.test/'`). Dedup sets MUST be keyed by this on BOTH sides — raw seed
 * strings would miss the normalized self-link `'/' -> 'http://a.test/'` and
 * double-audit the root (review round 1, Defect 1). Unparseable URLs keep
 * their raw string as the key.
 */
export function normKey(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

/** Origin (`scheme://host[:port]`, path dropped) of an absolute URL, or null if unparseable. */
export function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}
