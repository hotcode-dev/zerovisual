import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-2b62c808 (Ponytail Rung 1): inside the
// captureDomContext page.evaluate callback, `if (!el) { el = document.body; }`
// narrows `el` to non-null (document.body is typed HTMLElement), so the six
// `el ? X : Y` ternaries and the `if (styles)` wrapper had unreachable
// false/else branches. They were simplified to their true branches.
//
// This test pins:
//   1. The document.body fallback still exists (exactly once).
//   2. The dead else-branches do not come back (`: 'body'`, `: null`,
//      `: undefined` on el-derived values, and the `if (styles)` wrapper).
//   3. The true branches survive: getCssSelector/tagName/getComputedStyle/
//      getBoundingClientRect/collectAccessibility are called unconditionally.
const src = readRepoFile('src/core/dom-extractor.ts');

describe('captureDomContext unreachable el null-guards removed', () => {
  it('keeps the document.body fallback exactly once', () => {
    const occurrences = (src.match(/if \(!el\) \{\s*el = document\.body;\s*\}/g) ?? []).length;
    expect(occurrences).toBe(1);
  });

  it('has no dead el-ternary else-branches', () => {
    // The removed guards all sat immediately after the fallback.
    expect(src).not.toMatch(/el\s*\?\s*getCssSelector\(/);
    expect(src).not.toMatch(/el\s*\?\s*el\.tagName\.toLowerCase\(\)\s*:\s*'body'/);
    expect(src).not.toMatch(/el\s*\?\s*window\.getComputedStyle\(el\)\s*:\s*null/);
    expect(src).not.toMatch(/el\s*\?\s*el\.getBoundingClientRect\(\)\s*:\s*null/);
    expect(src).not.toMatch(/el\s*\?\s*collectAccessibility\(el, tagName\)\s*:\s*undefined/);
    // The `if (styles)` wrapper around the computed-styles loop is gone.
    expect(src).not.toMatch(/if \(styles\) \{\s*for \(const prop of allowedProps\)/);
  });

  it('calls the helpers unconditionally on the true branches', () => {
    expect(src).toMatch(/const resolvedSelector = getCssSelector\(el, \{/);
    expect(src).toMatch(/const tagName = el\.tagName\.toLowerCase\(\);/);
    expect(src).toMatch(/const styles = window\.getComputedStyle\(el\);/);
    expect(src).toMatch(/const rect = el\.getBoundingClientRect\(\);/);
    expect(src).toMatch(/const accessibility = collectAccessibility\(el, tagName\);/);
    // The computed-styles loop runs unconditionally (no styles guard).
    expect(src).toMatch(
      /const computed: Record<string, string> = \{\};\s*for \(const prop of allowedProps\) \{\s*computed\[prop\] = styles\[prop as any\] \|\| '';\s*\}/
    );
  });
});
