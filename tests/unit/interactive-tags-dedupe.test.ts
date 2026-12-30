import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-ef91395c (Ponytail Rung 2): the 5-tag "interactive
// HTML element" list was hardcoded in both src/core/dom-extractor.ts (captureDomContext
// isInteractive check) and src/core/heuristic-linter.ts (tap-target check). It is now a
// single exported constant INTERACTIVE_TAGS in heuristic-linter.ts, imported by
// dom-extractor.ts. This guard pins the dedup so the literal cannot be copied back into
// either file, pins both call sites that must keep using the constant, and pins the
// distinct 14-tag "has visible content" filter in dom-extractor.ts (a different concept
// that must NOT be merged into INTERACTIVE_TAGS).
//
// Updated for zf-hdz-6374e778: dom-extractor.ts must NOT reference INTERACTIVE_TAGS as
// a free variable inside a page.evaluate callback — Playwright serializes only the
// callback's source into the page realm, where module-scope bindings do not exist
// (ReferenceError). The list must travel through the evaluate args instead.
const linter = readRepoFile('src/core/heuristic-linter.ts');
const extractor = readRepoFile('src/core/dom-extractor.ts');

const count = (src: string, re: RegExp): number => (src.match(re) ?? []).length;

describe('INTERACTIVE_TAGS single source of truth (heuristic-linter + dom-extractor)', () => {
  it('defines INTERACTIVE_TAGS exactly once in heuristic-linter.ts with exactly the 5 built-in interactive tags', () => {
    expect(count(linter, /export const INTERACTIVE_TAGS/g), 'definition count').toBe(1);
    expect(linter).toContain("export const INTERACTIVE_TAGS = ['button', 'a', 'input', 'select', 'textarea'];");
  });

  it('uses INTERACTIVE_TAGS exactly once at the tap-target call site in heuristic-linter.ts', () => {
    expect(count(linter, /INTERACTIVE_TAGS\.includes\(tagName\.toLowerCase\(\)\)/g), 'call-site count').toBe(1);
    expect(linter).toContain(
      "isInteractive || INTERACTIVE_TAGS.includes(tagName.toLowerCase()) || computedStyles.cursor === 'pointer'"
    );
  });

  it('has no local interactiveTags array left in heuristic-linter.ts', () => {
    expect(linter).not.toContain("const interactiveTags = ['button', 'a', 'input', 'select', 'textarea'];");
    expect(linter).not.toMatch(/\binteractiveTags\b(?!\s*=\s*INTERACTIVE_TAGS)/);
  });

  it('imports INTERACTIVE_TAGS from ./heuristic-linter.js in dom-extractor.ts', () => {
    // Format-tolerant: the linter hook may wrap the import across lines.
    const m = extractor.match(/import\s*\{[^}]*\}\s*from\s*'\.\/heuristic-linter\.js';/);
    expect(m, 'no import from ./heuristic-linter.js found').not.toBeNull();
    expect(m![0]).toContain('INTERACTIVE_TAGS');
    expect(m![0]).toContain('lintElementHeuristics');
    expect(m![0]).toContain('lintPageLevelHeuristics');
  });

  it('plugs INTERACTIVE_TAGS through the evaluate args at every evaluate callback that needs it, and uses it exactly once at the isInteractive call site, keeping the role=button clause', () => {
    // A bare INTERACTIVE_TAGS reference inside the evaluate callback throws
    // ReferenceError in the page realm (Playwright serializes only the callback
    // source), so the constant must be passed via the evaluate args object.
    // Two callbacks need it: auditPageHeuristics (isInteractive per element)
    // and captureDomContext (FOCUS_VISIBLE focused-state probe gating,
    // zf-hdz-5d0bb4b4) — both must receive the SAME constant via args.
    expect(count(extractor, /interactiveTags:\s*INTERACTIVE_TAGS/g), 'args-plumbing count').toBe(2);
    expect(extractor).toContain("interactiveTags.includes(tag) || el.getAttribute('role') === 'button'");
    expect(count(extractor, /INTERACTIVE_TAGS\.includes\(tag\)/g), 'raw call-site count').toBe(0);
  });

  it('has no duplicated 5-tag inline literal in dom-extractor.ts', () => {
    expect(extractor).not.toContain("['button', 'a', 'input', 'select', 'textarea'].includes(tag)");
  });

  it('leaves the distinct visible-content tag filter in dom-extractor.ts untouched', () => {
    // This 14-tag "has visible content" allow-list is a different concept and must
    // not be merged with or replaced by INTERACTIVE_TAGS.
    expect(extractor).toContain(
      "['button', 'a', 'input', 'select', 'textarea', 'img', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li'].includes("
    );
  });

  it('does not introduce a circular import: heuristic-linter.ts does not import from dom-extractor', () => {
    expect(linter).not.toContain("from './dom-extractor.js'");
  });
});
