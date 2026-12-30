import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-27d53154 (Ponytail Rung 1):
// normalizePropValue in src/core/penpot-parser.ts carried a `prop === 'fill'`
// clause that could never fire. The function is module-private and called only
// from diffPenpotAgainstDom, always with normalizePropName(prop), and
// normalizePropName maps 'fill' -> 'backgroundColor' — 'fill' is a map key, so
// it is always mapped, and the fallback returns the input unchanged only for
// non-key inputs. normalizedProp can therefore never equal 'fill'. The dead
// clause was removed; behavior is unchanged.
const src = readRepoFile('src/core/penpot-parser.ts');

describe('penpot-parser: dead fill clause removed from normalizePropValue', () => {
  it("normalizePropValue no longer matches prop === 'fill'", () => {
    expect(src).not.toContain("prop === 'fill'");
  });

  it('keeps the live color-normalization siblings (backgroundColor, color, stroke)', () => {
    // 'stroke' is live: normalizePropName has no 'stroke' mapping, so JSON/DTCG
    // tokens carrying a stroke property keep the key and reach this branch.
    expect(src).toContain("prop === 'backgroundColor'");
    expect(src).toContain("prop === 'color'");
    expect(src).toContain("prop === 'stroke'");
  });

  it('keeps the fill -> backgroundColor mapping that makes the clause dead', () => {
    // The invariant that makes the removal safe: if this mapping were dropped,
    // raw 'fill' keys would reach normalizePropValue unnormalized.
    expect(src).toMatch(/fill:\s*'backgroundColor'/);
  });
});
