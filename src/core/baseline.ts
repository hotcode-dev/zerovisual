import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { slugify } from './slug.js';
import { HeuristicRuleSchema, type HeuristicRule, type HeuristicViolation } from './schema.js';

/**
 * URL normalization helpers — intentionally mirrored (inlined) from the
 * module-private `normKey`/`originOf` in `site-discovery.ts` instead of being
 * imported: that file is outside this increment's allowed surface, and both
 * are tiny pure functions. Keep them in sync with site-discovery.ts — the
 * baseline keys/matches pages by the SAME normalized form the crawl dedup
 * uses, so raw spellings of one URL ('http://a.test' vs 'http://a.test/')
 * can never double-count.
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
 * Cross-run baseline persistence for `design-qa --compare` (Increment 3).
 *
 * After every run with at least one successful page, the current per-page
 * heuristic-violation counts (url -> rule -> count) are persisted to
 * `<outputDir>/baselines/<siteKey>.json` — the LATEST audited state of the
 * site (latest-state semantics; no snapshot history/retention). A later
 * `--compare` run loads that file, reports per-page rule-level deltas
 * (added / fixed / worsened), then refreshes the baseline to the current run.
 *
 * Internal surface — intentionally NOT re-exported from the `src/index.ts`
 * barrel (same precedent as `site-discovery.ts` / `provider-math.ts`).
 */

/** One audited page: the normalized page key + per-rule violation counts. */
export interface PageRuleCounts {
  /** Raw audited URL (normalized with `normKey` before any matching/storage). */
  url: string;
  /** Heuristic rule -> violation count. A page with no violations has `{}`. */
  ruleCounts: Record<string, number>;
}

/** Persisted page entry: normalized page key + per-rule counts. */
export const BaselinePageSchema = z.object({
  url: z.string(),
  rules: z.record(HeuristicRuleSchema, z.number().int().nonnegative())
});
export type BaselinePage = z.infer<typeof BaselinePageSchema>;

/** The persisted baseline file: one site's latest audited state. */
export const BaselineFileSchema = z.object({
  siteKey: z.string(),
  updatedAt: z.string().datetime(),
  pages: z.array(BaselinePageSchema)
});
export type BaselineFile = z.infer<typeof BaselineFileSchema>;

/** One rule whose count changed between baseline and current run. */
export interface RuleDelta {
  rule: HeuristicRule;
  from: number;
  to: number;
}

/** Per-page delta: only pages with at least one changed rule are reported. */
export interface PageDelta {
  /** Raw URL of the CURRENT run (the stable join key is the normKey form). */
  url: string;
  /** Rules with no baseline entry (from = 0, to > 0). */
  added: RuleDelta[];
  /** Rules whose count strictly decreased (to < from, including to = 0). */
  fixed: RuleDelta[];
  /** Rules present in both runs whose count increased (to > from). */
  worsened: RuleDelta[];
}

/** The `--compare` result: carried in the --json multi-target shape + human summary. */
export interface CompareResult {
  siteKey: string;
  /** False when no baseline existed: the diff was skipped (first run). */
  hadBaseline: boolean;
  /** Only pages with at least one changed rule. Empty when nothing changed. */
  pages: PageDelta[];
  /** Rule-entry counts per category (sum over `pages`). */
  totals: { added: number; fixed: number; worsened: number };
}

/** Stable per-site baseline key: slugified origin of any audited URL. */
export function baselineSiteKey(url: string): string {
  return slugify(originOf(url) ?? url);
}

/** Directory holding the per-site baseline sidecars, under the run's output dir. */
export function baselineDirFor(outputDir: string): string {
  return path.join(outputDir, 'baselines');
}

/** Baseline sidecar path for a site key under the run's output dir. */
export function baselineFileFor(outputDir: string, siteKey: string): string {
  return path.join(baselineDirFor(outputDir), `${siteKey}.json`);
}

/**
 * Load the persisted baseline for a site. Returns null when the file is
 * missing, unreadable, or fails schema validation — a corrupt or incompatible
 * baseline degrades to the graceful first-run path (skip the diff, refresh on
 * write) instead of hard-failing the run.
 */
export function loadBaseline(outputDir: string, siteKey: string): BaselineFile | null {
  let raw: string;
  try {
    raw = fs.readFileSync(baselineFileFor(outputDir, siteKey), 'utf-8');
  } catch {
    return null; // missing (or unreadable) -> graceful skip
  }
  try {
    return BaselineFileSchema.parse(JSON.parse(raw));
  } catch {
    return null; // corrupt/incompatible -> graceful skip (self-heals on the next write)
  }
}

/**
 * Persist the current run as the site's latest baseline (latest-state
 * semantics: the file is fully replaced, never appended). Pages are keyed by
 * the SAME normalized URL form used for delta matching, so both sides of a
 * comparison can never drift on raw-vs-normalized spelling.
 */
export function writeBaseline(outputDir: string, siteKey: string, pages: PageRuleCounts[]): string {
  const file = baselineFileFor(outputDir, siteKey);
  const baseline: BaselineFile = {
    siteKey,
    updatedAt: new Date().toISOString(),
    pages: pages.map(p => ({ url: normKey(p.url), rules: p.ruleCounts }))
  };
  const validated = BaselineFileSchema.parse(baseline);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(validated, null, 2), 'utf-8');
  return file;
}

/** Count heuristic violations per rule (the baseline stores counts, not elements). */
export function countViolationsByRule(violations: HeuristicViolation[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of violations) {
    counts[v.rule] = (counts[v.rule] ?? 0) + 1;
  }
  return counts;
}

/**
 * Compute per-page rule-level deltas between a persisted baseline and the
 * current run. Pure (no I/O): both sides are matched on the normKey form of
 * each page URL, so 'http://a.test' and 'http://a.test/' are the same page.
 *
 * Contract (pinned): a rule is `fixed` iff `to < from` — a strict decrease,
 * including a drop to zero (a rule going 5->2 is fixed, not "unchanged").
 * `added` = from 0 -> to > 0; `worsened` = to > from with from > 0.
 * Pages present in the baseline but absent from the current run are NOT
 * reported: the baseline is refreshed to the current run's pages (a page
 * missing from a previous partial run reappears as `added` on the next full
 * run — specified latest-state behavior, not a delta-engine concern).
 */
export function computeBaselineDeltas(baseline: BaselineFile, current: PageRuleCounts[]): CompareResult {
  const baselineByUrl = new Map(baseline.pages.map(p => [p.url, p]));
  const pages: PageDelta[] = [];
  const totals = { added: 0, fixed: 0, worsened: 0 };

  for (const page of current) {
    const prevRules = baselineByUrl.get(normKey(page.url))?.rules ?? {};
    const added: RuleDelta[] = [];
    const fixed: RuleDelta[] = [];
    const worsened: RuleDelta[] = [];
    // Deterministic rule order: sorted union of both sides' rule names.
    const ruleNames = [...new Set([...Object.keys(prevRules), ...Object.keys(page.ruleCounts)])].sort();
    for (const ruleName of ruleNames) {
      // A schema-validated baseline only ever carries HeuristicRule keys.
      const from = prevRules[ruleName as HeuristicRule] ?? 0;
      const to = page.ruleCounts[ruleName] ?? 0;
      if (to === from) continue; // unchanged: never reported
      const delta: RuleDelta = { rule: ruleName as HeuristicRule, from, to };
      if (from === 0)
        added.push(delta); // to > 0: new rule on this page
      else if (to < from)
        fixed.push(delta); // strict decrease, incl. to = 0
      else worsened.push(delta); // to > from: rule already present
    }
    if (added.length > 0 || fixed.length > 0 || worsened.length > 0) {
      pages.push({ url: page.url, added, fixed, worsened });
    }
    totals.added += added.length;
    totals.fixed += fixed.length;
    totals.worsened += worsened.length;
  }

  return { siteKey: baseline.siteKey, hadBaseline: true, pages, totals };
}
