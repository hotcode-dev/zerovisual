import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Drift-guard for zf-hdz-935bfddd (Ponytail Rung 1):
// The published benchmark summary (README, guides/benchmarks.mdx, and the
// landing page) hand-states aggregate rows. A dataset revision updated 3 of
// 5 rows and left the Total-Tokens and Latency rows stale, so the docs
// contradicted the repo's own shipped dataset.
//
// These rows are meant to be simple aggregates over
// web/src/data/benchmark-sessions.json (sums / averages over all cases).
// This test recomputes every row from that dataset and asserts each published
// surface states the same values, so the next dataset revision forces the
// docs to be regenerated (or the test fails loudly) rather than rot.

// The shipped dataset is the source of truth.
const CASES: Array<Record<string, any>> = JSON.parse(readRepoFile('web/src/data/benchmark-sessions.json'));

const N = CASES.length;

const sum = (side: 'without' | 'with', key: string): number => CASES.reduce((acc, c) => acc + c[side][key], 0);
const avg = (side: 'without' | 'with', key: string): number => sum(side, key) / N;

// ── Recomputed aggregate values (authoritative) ──────────────────────────
const totWo = sum('without', 'totalTokens'); // 27,139
const totWi = sum('with', 'totalTokens'); // 18,105
const tokenPct = ((totWi - totWo) / totWo) * 100; // ≈ -33.3

const latWo = avg('without', 'latencyMs') / 1000; // ≈ 75.1 s
const latWi = avg('with', 'latencyMs') / 1000; // ≈ 66.8 s

const vitWo = sum('without', 'imageTokens'); // 8,756
const vitWi = sum('with', 'imageTokens'); // 1,304
const vitPct = ((vitWi - vitWo) / vitWo) * 100; // ≈ -85.1

const payWo = sum('without', 'imagePayloadBytes') / 1024; // ≈ 638.9 KB
const payWi = sum('with', 'imagePayloadBytes') / 1024; // ≈ 71.8 KB
const payPct = ((payWi - payWo) / payWo) * 100; // ≈ -88.8

const accWo = avg('without', 'accuracyScore'); // ≈ 59.1%
const accWi = avg('with', 'accuracyScore'); // ≈ 68.2%
const accDelta = accWi - accWo; // ≈ +9.1pp

// Live vs synthetic split: real-website cases carry "real-" in their id.
const liveCount = CASES.filter(c => c.id.includes('real-')).length;
const synthCount = N - liveCount;

// ── Formatters mirroring the published copy ──────────────────────────────
const int = (n: number): string => n.toLocaleString('en-US');
const one = (n: number): string => n.toFixed(1);

const indexSrc = readRepoFile('web/src/pages/index.astro');
const mdxSrc = readRepoFile('web/src/content/docs/guides/benchmarks.mdx');
const readmeSrc = readRepoFile('README.md');

// The landing page uses compact "raw → optimized" spans; docs/README use
// full table rows with "tokens"/"seconds" suffixes.
const docSurfaces = [mdxSrc, readmeSrc];

describe('benchmark aggregate summary matches benchmark-sessions.json', () => {
  it('ships exactly 11 cases split 5 live + 6 synthetic', () => {
    expect(N).toBe(11);
    expect(liveCount).toBe(5);
    expect(synthCount).toBe(6);
  });

  it('total-tokens row matches the computed sum', () => {
    const withoutStr = `${int(totWo)} tokens`;
    const withStr = `${int(totWi)} tokens`;
    const pctStr = `${one(tokenPct)}% Total Tokens Saved`;
    for (const src of docSurfaces) {
      expect(src).toContain(withoutStr);
      expect(src).toContain(withStr);
      expect(src).toContain(pctStr);
    }
    // Landing page uses the compact "raw → optimized tok" form.
    expect(indexSrc).toContain(`${int(totWo)} \u2192 ${int(totWi)} tok`);
    expect(indexSrc).toContain(`${one(tokenPct)}%`);
  });

  it('latency row matches the computed average', () => {
    for (const src of docSurfaces) {
      expect(src).toContain(`${one(latWo)} seconds`);
      expect(src).toContain(`${one(latWi)} seconds`);
    }
  });

  it('ViT / payload / accuracy rows still match the data', () => {
    for (const src of docSurfaces) {
      expect(src).toContain(`${int(vitWo)} tokens`);
      expect(src).toContain(`${int(vitWi)} tokens`);
      expect(src).toContain(`${one(vitPct)}%`);
      expect(src).toContain(`${one(payWo)} KB`);
      expect(src).toContain(`${one(payWi)} KB`);
      expect(src).toContain(`${one(payPct)}%`);
      expect(src).toContain(`${one(accWo)}%`);
      expect(src).toContain(`${one(accWi)}%`);
      expect(src).toContain(`+${one(accDelta)}%`);
    }
    // Landing page compact forms
    expect(indexSrc).toContain(`${int(vitWo)} \u2192 ${int(vitWi)} tok`);
    expect(indexSrc).toContain(`${one(vitPct)}%`);
    expect(indexSrc).toContain(`${one(payWo)} \u2192 ${one(payWi)} KB`);
    expect(indexSrc).toContain(`${one(payPct)}%`);
    expect(indexSrc).toContain(`${one(accWo)}% \u2192 ${one(accWi)}%`);
    expect(indexSrc).toContain(`+${one(accDelta)}%`);
  });

  it('scenario copy reflects the live/synthetic split', () => {
    expect(indexSrc).toContain(`across ${N} scenarios (${liveCount} live + ${synthCount} synthetic)`);
    expect(readmeSrc).toContain(`all ${N} scenarios (${liveCount} live + ${synthCount} synthetic)`);
  });

  it('no stale pre-fix aggregates survive in any published surface', () => {
    const stale = [
      '25,748',
      '-29.7%',
      '67.4 seconds',
      '66.4 seconds',
      'real-world scenarios',
      'live website scenarios'
    ];
    for (const literal of stale) {
      for (const src of [indexSrc, mdxSrc, readmeSrc]) {
        expect(src, `stale "${literal}" still present`).not.toContain(literal);
      }
    }
  });
});
