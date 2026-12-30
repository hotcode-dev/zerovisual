import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  baselineSiteKey,
  baselineDirFor,
  baselineFileFor,
  loadBaseline,
  writeBaseline,
  countViolationsByRule,
  computeBaselineDeltas,
  BaselineFileSchema,
  type PageRuleCounts
} from '../../src/core/baseline.js';
import { makeTmpDir, cleanupTmpDirs } from '../helpers/tmp-dir.js';

// Unit coverage for the Increment 3 cross-run baseline module: round-trip
// persistence, the pinned delta contract (fixed = to < from, including a
// nonzero decrease — review Nit #1), normKey matching on BOTH sides of a
// comparison (the repo's URL-dedup gotcha), and the graceful missing/corrupt
// baseline paths.

describe('design-qa cross-run baseline (Increment 3)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir('zv-baseline-');
  });
  afterEach(() => {
    cleanupTmpDirs();
  });

  describe('baselineSiteKey', () => {
    it('is the slugified origin: stable across paths, distinct per host/port', () => {
      expect(baselineSiteKey('http://root.test')).toBe('http-root-test');
      expect(baselineSiteKey('http://root.test/about')).toBe('http-root-test');
      expect(baselineSiteKey('http://root.test/')).toBe('http-root-test');
      expect(baselineSiteKey('http://localhost:3000')).toBe('http-localhost-3000');
      expect(baselineSiteKey('http://other.test')).toBe('http-other-test');
      expect(baselineSiteKey('http://localhost:3001')).toBe('http-localhost-3001');
    });

    it('falls back to the slugified raw URL when the origin is unparseable', () => {
      // Not reachable via validated --url targets (parseDesignQaTargets rejects
      // unparseable URLs first), but the fallback keeps the function total.
      expect(baselineSiteKey('not a url')).toBe('not-a-url');
    });
  });

  describe('writeBaseline / loadBaseline round-trip', () => {
    it('writes to <outputDir>/baselines/<siteKey>.json and reads back identically', () => {
      const pages: PageRuleCounts[] = [
        { url: 'http://root.test', ruleCounts: { CONTRAST: 2, TAP_TARGET: 1 } },
        { url: 'http://root.test/about', ruleCounts: {} }
      ];

      const file = writeBaseline(tmpDir, 'http-root-test', pages);
      expect(file).toBe(path.join(tmpDir, 'baselines', 'http-root-test.json'));
      expect(baselineDirFor(tmpDir)).toBe(path.join(tmpDir, 'baselines'));
      expect(baselineFileFor(tmpDir, 'http-root-test')).toBe(file);

      const loaded = loadBaseline(tmpDir, 'http-root-test');
      expect(loaded).not.toBeNull();
      expect(loaded!.siteKey).toBe('http-root-test');
      // updatedAt round-trips through z.string().datetime() (zod 3.25.76
      // accepts new Date().toISOString()).
      expect(() => BaselineFileSchema.parse(loaded)).not.toThrow();
      expect(new Date(loaded!.updatedAt).toISOString()).toBe(loaded!.updatedAt);
      // Page URLs are stored in the normKey form (trailing slash added for a
      // bare origin) so both sides of a future comparison match.
      expect(loaded!.pages).toEqual([
        { url: 'http://root.test/', rules: { CONTRAST: 2, TAP_TARGET: 1 } },
        { url: 'http://root.test/about', rules: {} }
      ]);
    });

    it('replaces the whole file on every write (latest-state semantics, no history)', () => {
      writeBaseline(tmpDir, 'http-root-test', [{ url: 'http://root.test', ruleCounts: { CONTRAST: 3 } }]);
      writeBaseline(tmpDir, 'http-root-test', [{ url: 'http://root.test', ruleCounts: {} }]);

      const loaded = loadBaseline(tmpDir, 'http-root-test');
      expect(loaded!.pages).toHaveLength(1);
      expect(loaded!.pages[0]!.rules).toEqual({});
      // Exactly one sidecar per site — no snapshot files accumulate.
      expect(fs.readdirSync(baselineDirFor(tmpDir))).toEqual(['http-root-test.json']);
    });

    it('returns null when no baseline exists (graceful first run)', () => {
      expect(loadBaseline(tmpDir, 'http-root-test')).toBeNull();
    });

    it('returns null when the baseline file is corrupt or schema-invalid (self-heals on write)', () => {
      fs.mkdirSync(baselineDirFor(tmpDir), { recursive: true });
      const file = baselineFileFor(tmpDir, 'http-root-test');
      fs.writeFileSync(file, 'not json {', 'utf-8');
      expect(loadBaseline(tmpDir, 'http-root-test')).toBeNull();

      fs.writeFileSync(file, JSON.stringify({ siteKey: 'x', updatedAt: 'yesterday', pages: [] }), 'utf-8');
      expect(loadBaseline(tmpDir, 'http-root-test')).toBeNull();

      fs.writeFileSync(
        file,
        JSON.stringify({
          siteKey: 'http-root-test',
          updatedAt: new Date().toISOString(),
          pages: [{ url: 'u', rules: { NOT_A_RULE: 1 } }]
        }),
        'utf-8'
      );
      expect(loadBaseline(tmpDir, 'http-root-test')).toBeNull();
    });
  });

  describe('countViolationsByRule', () => {
    it('counts violations per rule and returns {} for an empty list', () => {
      expect(countViolationsByRule([])).toEqual({});
      const violations = [
        { rule: 'CONTRAST', element: 'a', expected: 'e', actual: 'x' },
        { rule: 'CONTRAST', element: 'b', expected: 'e', actual: 'x' },
        { rule: 'TAP_TARGET', element: 'c', expected: 'e', actual: 'x' }
      ] as any[];
      expect(countViolationsByRule(violations)).toEqual({ CONTRAST: 2, TAP_TARGET: 1 });
    });
  });

  describe('computeBaselineDeltas', () => {
    const baseline = (pages: { url: string; rules: Record<string, number> }[]) =>
      BaselineFileSchema.parse({
        siteKey: 'http-root-test',
        updatedAt: new Date().toISOString(),
        pages
      });

    it('reports a rule with no baseline entry as added (from 0 -> to)', () => {
      const result = computeBaselineDeltas(baseline([{ url: 'http://root.test/', rules: {} }]), [
        { url: 'http://root.test', ruleCounts: { CONTRAST: 2 } }
      ]);
      expect(result.hadBaseline).toBe(true);
      expect(result.pages).toEqual([
        { url: 'http://root.test', added: [{ rule: 'CONTRAST', from: 0, to: 2 }], fixed: [], worsened: [] }
      ]);
      expect(result.totals).toEqual({ added: 1, fixed: 0, worsened: 0 });
    });

    it('reports a rule dropping to zero as fixed (to < from)', () => {
      const result = computeBaselineDeltas(baseline([{ url: 'http://root.test/', rules: { TAP_TARGET: 3 } }]), [
        { url: 'http://root.test', ruleCounts: {} }
      ]);
      expect(result.pages[0]!.fixed).toEqual([{ rule: 'TAP_TARGET', from: 3, to: 0 }]);
      expect(result.pages[0]!.added).toEqual([]);
    });

    it('reports a NONZERO decrease as fixed (pinned contract: fixed = to < from, review Nit #1)', () => {
      // 5 -> 2 is "fixed" per the interface contract even though the rule is
      // not gone; a literal "(to = 0)" reading would silently drop it.
      const result = computeBaselineDeltas(baseline([{ url: 'http://root.test/', rules: { SPACING_GRID: 5 } }]), [
        { url: 'http://root.test', ruleCounts: { SPACING_GRID: 2 } }
      ]);
      expect(result.pages[0]!.fixed).toEqual([{ rule: 'SPACING_GRID', from: 5, to: 2 }]);
      expect(result.pages[0]!.worsened).toEqual([]);
    });

    it('reports an increase on an existing rule as worsened', () => {
      const result = computeBaselineDeltas(baseline([{ url: 'http://root.test/', rules: { CONTRAST: 1 } }]), [
        { url: 'http://root.test', ruleCounts: { CONTRAST: 4 } }
      ]);
      expect(result.pages[0]!.worsened).toEqual([{ rule: 'CONTRAST', from: 1, to: 4 }]);
      expect(result.pages[0]!.fixed).toEqual([]);
      expect(result.totals).toEqual({ added: 0, fixed: 0, worsened: 1 });
    });

    it('omits unchanged rules and unchanged pages entirely', () => {
      const result = computeBaselineDeltas(
        baseline([{ url: 'http://root.test/', rules: { CONTRAST: 2, TAP_TARGET: 1 } }]),
        [{ url: 'http://root.test', ruleCounts: { CONTRAST: 2, TAP_TARGET: 1 } }]
      );
      expect(result.pages).toEqual([]);
      expect(result.totals).toEqual({ added: 0, fixed: 0, worsened: 0 });
    });

    it('matches pages by the normKey form on BOTH sides (no false added for spelling variants)', () => {
      // Baseline stored 'http://root.test/' (normKey of a bare origin); the
      // current run audits the raw 'http://root.test' spelling -> same page.
      const result = computeBaselineDeltas(baseline([{ url: 'http://root.test/', rules: { CONTRAST: 1 } }]), [
        { url: 'http://root.test', ruleCounts: { CONTRAST: 1 } }
      ]);
      expect(result.pages).toEqual([]);

      // Reverse direction: baseline has the slashed form stored, current run
      // passes the unslashed raw URL with a changed count.
      const result2 = computeBaselineDeltas(baseline([{ url: 'http://root.test/about', rules: { CONTRAST: 1 } }]), [
        { url: 'http://root.test/about#section', ruleCounts: { CONTRAST: 3 } }
      ]);
      // Fragment-stripped normKey makes these the same page -> worsened, not added.
      expect(result2.pages[0]!.worsened).toEqual([{ rule: 'CONTRAST', from: 1, to: 3 }]);
      expect(result2.pages[0]!.added).toEqual([]);
    });

    it('ignores baseline pages absent from the current run (latest-state refresh semantics)', () => {
      // A page missing from a previous partial run is NOT reported as removed;
      // it simply drops out of the baseline when the file is refreshed.
      const result = computeBaselineDeltas(
        baseline([
          { url: 'http://root.test/', rules: { CONTRAST: 1 } },
          { url: 'http://root.test/miss', rules: { TAP_TARGET: 2 } }
        ]),
        [{ url: 'http://root.test', ruleCounts: { CONTRAST: 1 } }]
      );
      expect(result.pages).toEqual([]);
    });

    it('a page absent from the baseline reports all its rules as added (partial-run -> full-run, review Nit #3)', () => {
      const result = computeBaselineDeltas(baseline([]), [
        { url: 'http://root.test/miss', ruleCounts: { TAP_TARGET: 2, CONTRAST: 1 } }
      ]);
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0]!.added).toEqual([
        { rule: 'CONTRAST', from: 0, to: 1 },
        { rule: 'TAP_TARGET', from: 0, to: 2 }
      ]);
    });

    it('emits rules in deterministic sorted order (stable diffs for CI logs)', () => {
      const result = computeBaselineDeltas(baseline([]), [
        { url: 'http://root.test', ruleCounts: { TAP_TARGET: 1, CONTRAST: 1, SPACING_GRID: 1 } }
      ]);
      expect(result.pages[0]!.added.map(d => d.rule)).toEqual(['CONTRAST', 'SPACING_GRID', 'TAP_TARGET']);
    });
  });
});
