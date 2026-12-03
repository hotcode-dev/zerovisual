import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-5fd9a571 (Ponytail Rung 6 / Rung 2): the
// 4-field provider options object used by ZeroVisualReporter.onTestEnd was
// constructed twice inline — once for optimizeImageForProvider and once
// inside the collectCompanionImages options. It is now a single local
// binding `providerOptions`, reused by both call sites via
// `{ artifactsDir, ...providerOptions }`.
//
// This is a pure refactor (no behavior change); the integration suite
// (tests/integration/reporter-aggregation.test.ts) already exercises
// onTestEnd end-to-end. What a future Auto-Merge edit can silently break is
// the dedup itself: re-inlining the object at one of the two call sites, or
// drifting a single config field between the two. These source guards pin:
//   1. the 4-field object is built exactly once (one source of truth);
//   2. both consumers read that binding rather than re-spelling the fields.
//
// The guarded literals are object-member assignments (`provider: …` etc.),
// which onEnd() uses only as positional arguments — so each appears exactly
// once in the file and is safe to count globally.

const REPORTER = 'src/reporter/playwright-reporter.ts';

function occurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    n += 1;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

describe('ZeroVisualReporter provider-options dedup source guards', () => {
  const src = () => readRepoFile(REPORTER);

  it('declares a single providerOptions binding after diff detection', () => {
    expect(src()).toMatch(/const providerOptions = \{/);
    // The binding is defined before either consumer in the method body.
    const declIdx = src().indexOf('const providerOptions = {');
    expect(declIdx).toBeGreaterThan(-1);
    expect(src().indexOf('optimizeImageForProvider(diffBuffer, providerOptions)', declIdx)).toBeGreaterThan(declIdx);
    expect(src().indexOf('{ artifactsDir, ...providerOptions }', declIdx)).toBeGreaterThan(declIdx);
  });

  it('builds the 4-field object exactly once (one source of truth)', () => {
    // Before the dedup each of these object-member literals appeared twice
    // (optimizeImageForProvider + collectCompanionImages); now each appears
    // exactly once, inside the providerOptions binding.
    expect(occurrences(src(), 'provider: this.config.targetProvider')).toBe(1);
    expect(occurrences(src(), 'lowTokenMode: this.config.lowTokenMode')).toBe(1);
    expect(occurrences(src(), 'customDimensions: this.config.customDimensions')).toBe(1);
    expect(occurrences(src(), 'cropBox: diffDetection.boundingBox')).toBe(1);
  });

  it('routes the diff optimization through the shared binding', () => {
    expect(src()).toContain('optimizeImageForProvider(diffBuffer, providerOptions)');
    // The old inline-object call site is gone.
    expect(src()).not.toMatch(/optimizeImageForProvider\(\s*diffBuffer,\s*\{/);
  });

  it('routes companion-image collection through the shared binding', () => {
    // collectCompanionImages keeps its artifactsDir but spreads the shared
    // provider options instead of re-spelling the four config fields.
    expect(src()).toMatch(/\{\s*artifactsDir,\s*\.\.\.providerOptions\s*\}/);
    // The global occurrence counts above already guarantee no second inline
    // copy of the provider fields exists anywhere in the file.
  });
});
