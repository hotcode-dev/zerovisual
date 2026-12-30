import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-fe24f999 (Ponytail Rung 1): the null-guards on
// providerSelect/diffWidthInput/diffHeightInput inside update() and
// handleFile() were unreachable — setupCalculator() early-returns on the same
// const bindings before any closure that re-checks them can run, and TS
// narrowing persists into those closures. The dead guards were deleted.
//
// This test pins:
//   1. The setupCalculator-level early return still exists (exactly once).
//   2. The dead re-check inside update() does not come back.
//   3. handleFile() keeps ONLY its live checks (!file / image type) — the
//      dead diffWidthInput/diffHeightInput conjuncts stay deleted.
//   4. update() starts directly with provider access, and its wiring to the
//      DOM events is untouched.
const astro = readRepoFile('web/src/components/TokenCalculator.astro');

describe('TokenCalculator.astro unreachable null-guards removed', () => {
  it('keeps the setupCalculator-level early return exactly once', () => {
    const occurrences = (
      astro.match(/^ {4}if \(!providerSelect \|\| !diffWidthInput \|\| !diffHeightInput\) return;$/gm) ?? []
    ).length;
    expect(occurrences).toBe(1);
  });

  it('has no dead re-check inside update()', () => {
    // The removed guard was indented 6 spaces (inside function update()).
    expect(astro).not.toMatch(/^ {6}if \(!providerSelect \|\| !diffWidthInput \|\| !diffHeightInput\)/m);
    // update() now opens straight into the narrowed const access.
    expect(astro).toMatch(/function update\(\) \{\s*const provider = providerSelect\.value;/);
  });

  it('reduces handleFile() to the live checks only', () => {
    expect(astro).toContain("if (!file || !file.type.startsWith('image/')) return;");
    // The dead conjuncts must not be reintroduced after the type check.
    expect(astro).not.toContain("startsWith('image/') || !diffWidthInput");
    expect(astro).not.toContain("startsWith('image/') || !diffHeightInput");
  });

  it('keeps the update() wiring intact', () => {
    expect(astro).toContain('providerSelect.onchange = update;');
    expect(astro).toContain('diffWidthInput.oninput = update;');
    expect(astro).toContain('diffHeightInput.oninput = update;');
    expect(astro).toMatch(/^ {4}update\(\);$/m); // final call in setupCalculator
  });
});
