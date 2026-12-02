import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-e61f9000 (Ponytail Rung 5): the scoped .sr-only
// block in TokenCalculator.astro was a verbatim copy of Tailwind v4's built-in
// sr-only utility. Tailwind is already imported (tailwindcss/utilities.css
// layer(utilities) in custom.css with @source "../"), so the utility is
// generated and applied without any local definition.
//
// This test pins:
//   1. The scoped .sr-only rule is gone from TokenCalculator.astro.
//   2. The file input still carries class="sr-only" so Tailwind's utility applies.
//   3. custom.css still imports tailwindcss/utilities.css so the utility is emitted.
const tokenCalc = readRepoFile('web/src/components/TokenCalculator.astro');
const css = readRepoFile('web/src/styles/custom.css');

describe('TokenCalculator.astro sr-only delegation to Tailwind', () => {
  it('has no scoped .sr-only CSS rule', () => {
    // A scoped .sr-only block would appear as "  .sr-only {" (indented inside <style>)
    expect(tokenCalc).not.toMatch(/^\s*\.sr-only\s*\{/m);
  });

  it('keeps class="sr-only" on the image-upload input', () => {
    expect(tokenCalc).toContain('class="sr-only"');
  });
});

describe('custom.css still imports Tailwind utilities', () => {
  it('includes the tailwindcss/utilities.css layer import', () => {
    expect(css).toContain(`@import 'tailwindcss/utilities.css' layer(utilities);`);
  });

  it('scans web/src for utility usage via @source', () => {
    expect(css).toContain('@source "../"');
  });
});
