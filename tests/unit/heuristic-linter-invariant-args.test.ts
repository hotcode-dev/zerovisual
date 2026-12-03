import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for the per-function `add` closure refactor in
// src/core/heuristic-linter.ts (Ponytail Rung 2 / DRY).
//
// In the five element-level check functions the invariant trailing args
// (selector, boundingBox, viewportName) are destructured once from `input`
// and never reassigned, so they were re-typed on every createViolation call.
// Each function now binds them into a local add(rule, recommendation, actual)
// closure. Behavior is already pinned by tests/unit/heuristic-linter.test.ts
// (public API); these source-level assertions lock the refactor's structure so
// a future edit cannot silently reintroduce the repeated invariant-arg call
// sites. Same source-inspection convention as
// tests/unit/benchmark-html-page.test.ts.

const SRC = readRepoFile('src/core/heuristic-linter.ts');

// The five element-level functions (in source order) plus the page-level
// function that is deliberately out of scope for the refactor.
const FN_NAMES = [
  'checkSurfaceAndColorSlop',
  'checkScaffoldAndStructureSlop',
  'checkTypographyAndRhythmSlop',
  'checkRenderedVisualIntegrity',
  'lintElementHeuristics',
  'lintPageLevelHeuristics'
] as const;

// Return the text of a single exported function body, from its signature to
// the next `export function` (or EOF for the last one).
function fnBody(name: string): string {
  const start = SRC.indexOf(`export function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const nextIdxs = FN_NAMES.map(n => SRC.indexOf(`export function ${n}(`)).filter(i => i > start);
  const end = nextIdxs.length > 0 ? Math.min(...nextIdxs) : SRC.length;
  return SRC.slice(start, end);
}

// Matches a createViolation call that still passes the invariant tail directly
// (rule string, then a literal `selector`, and a trailing `boundingBox,` /
// `viewportName`). After the refactor this shape must not survive in the five
// target functions. Does NOT match the closure, whose first arg is `rule`
// (an identifier, not a quoted string).
const DIRECT_INVARIANT_CALL_RE =
  /createViolation\(\s*'([A-Z_0-9]+)',\s*\n\s*selector,\s*\n[\s\S]*?boundingBox,\s*\n\s*viewportName\s*\)/g;

// Each target function pushes to exactly one local array; the closure binds the
// invariant tail into it.
const EXPECTED: Array<{ name: (typeof FN_NAMES)[number]; array: string; calls: number }> = [
  { name: 'checkSurfaceAndColorSlop', array: 'violations', calls: 9 },
  { name: 'checkScaffoldAndStructureSlop', array: 'violations', calls: 4 },
  { name: 'checkTypographyAndRhythmSlop', array: 'violations', calls: 4 },
  { name: 'checkRenderedVisualIntegrity', array: 'violations', calls: 5 },
  { name: 'lintElementHeuristics', array: 'rawViolations', calls: 10 }
];

describe('heuristic-linter invariant-arg add() closures (Rung 2 refactor guard)', () => {
  it('binds selector/boundingBox/viewportName into exactly one add() closure per target function', () => {
    for (const { name, array, calls } of EXPECTED) {
      const body = fnBody(name);
      // Exactly one closure, pushing into that function's single array.
      expect(
        (
          body.match(
            new RegExp(`createViolation\\(rule, selector, recommendation, actual, boundingBox, viewportName\\)`, 'g')
          ) ?? []
        ).length
      ).toBe(1);
      expect(body).toContain(
        `${array}.push(createViolation(rule, selector, recommendation, actual, boundingBox, viewportName))`
      );
      // No createViolation call remains outside the closure in this function.
      expect((body.match(/createViolation\(/g) ?? []).length).toBe(1);
      // Every violation is pushed through the closure.
      const addCalls = (body.match(/(?<![.\w])add\(/g) ?? []).length;
      expect(addCalls).toBe(calls);
    }
  });

  it('removes every direct invariant-tail createViolation call from the five target functions', () => {
    for (const { name } of EXPECTED) {
      const matches = fnBody(name).match(DIRECT_INVARIANT_CALL_RE) ?? [];
      expect(matches).toHaveLength(0);
    }
  });

  it('leaves lintPageLevelHeuristics untouched (per-element args, no add closure)', () => {
    const body = fnBody('lintPageLevelHeuristics');
    // Its four calls iterate elements (h2.selector / h3.selector / lead.selector /
    // d.selector with per-element boxes), so they keep calling createViolation
    // directly and must not be routed through a closure.
    expect((body.match(/createViolation\(/g) ?? []).length).toBe(4);
    expect(body).not.toContain('const add');
    expect(body.match(DIRECT_INVARIANT_CALL_RE) ?? []).toHaveLength(0);
  });
});
