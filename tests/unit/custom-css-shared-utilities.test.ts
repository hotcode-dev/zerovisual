import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-591a20fe (Ponytail Rung 2): three CSS property
// blocks were duplicated near-verbatim between ImageCompare.astro and
// TokenCalculator.astro, each carrying its own scoped <style>. The shared base
// property sets were promoted into global utility classes in
// web/src/styles/custom.css (.zv-panel, .zv-mono-chip, .zv-section-title) and
// each component composes them via class name while keeping its own extras.
//
// This test pins the dedup so a future "revert the dedup / re-add the scoped
// copies" edit cannot silently reintroduce the duplication, and pins the
// component-specific extras so the composition does not silently lose styling.
// Companion to custom-css-dead-tokens.test.ts and custom-css-hero-buttons.test.ts.
const css = readRepoFile('web/src/styles/custom.css');
const imageCompare = readRepoFile('web/src/components/ImageCompare.astro');
const tokenCalc = readRepoFile('web/src/components/TokenCalculator.astro');

/** Extract the body (between braces) of the first CSS rule whose selector
 *  appears on its own line. Returns null if the selector is not found. */
function extractRule(src: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^[\\s]*${escaped}\\s*\\{`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  const start = m.index + m[0].length;
  let depth = 1;
  let i = start;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    i++;
  }
  return src.slice(start, i - 1);
}

const count = (src: string, re: RegExp): number => (src.match(re) ?? []).length;

describe('custom.css shared component utilities', () => {
  it('.zv-panel promotes the shared panel surface block', () => {
    const rule = extractRule(css, '.zv-panel');
    expect(rule, '.zv-panel missing from custom.css').not.toBeNull();
    expect(rule).toContain('background: var(--zv-surface, #0f141e);');
    expect(rule).toContain('border: 1px solid var(--zv-border, #1e2736);');
    expect(rule).toContain('border-radius: var(--zv-radius-lg, 14px);');
    expect(rule).toContain('padding: 1.5rem;');
  });

  it('.zv-mono-chip promotes the shared mono chip block', () => {
    const rule = extractRule(css, '.zv-mono-chip');
    expect(rule, '.zv-mono-chip missing from custom.css').not.toBeNull();
    expect(rule).toContain('font-size: 0.75rem;');
    expect(rule).toContain('font-weight: 600;');
    expect(rule).toContain('font-family: var(--sl-font-mono);');
    expect(rule).toContain('padding: 0.25rem 0.625rem;');
  });

  it('.zv-section-title promotes the three shared title lines', () => {
    const rule = extractRule(css, '.zv-section-title');
    expect(rule, '.zv-section-title missing from custom.css').not.toBeNull();
    expect(rule).toContain('font-weight: 600;');
    expect(rule).toContain('color: #cbd5e1;');
    expect(rule).toContain('margin-bottom: 0.5rem;');
  });

  it('.zv-panel carries the promoted 640px desktop padding override', () => {
    // Previously duplicated in both components' scoped <style> blocks as a
    // min-width:640px .compare-wrapper / .token-calc-container override
    // (zf-hdz-686408a7, Ponytail Rung 2).
    expect(css).toMatch(/@media \(min-width: 640px\) \{\s*\.zv-panel \{\s*padding: 2rem;\s*\}\s*\}/);
  });
});

describe('ImageCompare.astro composes the shared utilities', () => {
  it('compare-wrapper drops the promoted block but keeps its scoped extras', () => {
    const rule = extractRule(imageCompare, '.compare-wrapper');
    expect(rule, '.compare-wrapper rule missing').not.toBeNull();
    // Promoted lines must be gone from the scoped copy.
    expect(rule).not.toContain('background: var(--zv-surface');
    expect(rule).not.toContain('border: 1px solid var(--zv-border');
    expect(rule).not.toContain('border-radius: var(--zv-radius-lg');
    expect(rule).not.toContain('padding: 1.5rem;');
    // Component-specific extras must survive.
    expect(rule).toContain('position: relative;');
    expect(rule).toContain('overflow: hidden;');
  });

  it('no desktop padding override remains in the scoped <style> (promoted to .zv-panel)', () => {
    // zf-hdz-686408a7: the min-width:640px padding override moved to
    // custom.css; it must not be re-added to the component's scoped rule.
    expect(imageCompare).not.toContain('@media (min-width: 640px)');
  });

  it('compose .zv-panel on the compare-wrapper element', () => {
    expect(imageCompare).toContain('class="compare-wrapper zv-panel not-content"');
  });

  it('test-status-badge.fail drops the promoted chip block but keeps its extras', () => {
    const rule = extractRule(imageCompare, '.test-status-badge.fail');
    expect(rule, '.test-status-badge.fail rule missing').not.toBeNull();
    expect(rule).not.toContain('font-family: var(--sl-font-mono);');
    expect(rule).not.toContain('padding: 0.25rem 0.625rem;');
    expect(rule).not.toContain('font-size: 0.75rem;');
    expect(rule).toContain('background: rgba(225, 29, 72, 0.14);');
    expect(rule).toContain('border: 1px solid rgba(251, 113, 133, 0.35);');
    expect(rule).toContain('border-radius: 6px;');
    expect(rule).toContain('white-space: nowrap;');
  });

  it('compose .zv-mono-chip on both fail badges', () => {
    expect(count(imageCompare, /class="test-status-badge fail zv-mono-chip"/g)).toBe(2);
  });

  it('box-title keeps its own font-size and drops the three shared lines', () => {
    const rule = extractRule(imageCompare, '.box-title');
    expect(rule, '.box-title rule missing').not.toBeNull();
    expect(rule).toContain('font-size: 0.75rem;');
    expect(rule).not.toContain('font-weight: 600;');
    expect(rule).not.toContain('color: #cbd5e1;');
    expect(rule).not.toContain('margin-bottom: 0.5rem;');
  });

  it('compose .zv-section-title on both box titles', () => {
    expect(count(imageCompare, /class="box-title zv-section-title"/g)).toBe(2);
  });
});

describe('TokenCalculator.astro composes the shared utilities', () => {
  it('scoped .token-calc-container rule fully removed; 640px padding now on .zv-panel', () => {
    const rule = extractRule(tokenCalc, '.token-calc-container');
    // zf-hdz-686408a7: the scoped .token-calc-container rule was only the
    // desktop @media padding override, which moved to .zv-panel — the
    // selector no longer appears in the component's <style>.
    expect(rule, '.token-calc-container rule should be fully removed').toBeNull();
    expect(tokenCalc).not.toContain('@media (min-width: 640px)');
  });

  it('compose .zv-panel on the token-calc-container element', () => {
    expect(tokenCalc).toContain('class="token-calc-container zv-panel"');
  });

  it('badge-new drops the promoted chip block but keeps its extras', () => {
    const rule = extractRule(tokenCalc, '.badge-new');
    expect(rule, '.badge-new rule missing').not.toBeNull();
    expect(rule).not.toContain('font-family: var(--sl-font-mono);');
    expect(rule).not.toContain('padding: 0.25rem 0.625rem;');
    expect(rule).not.toContain('font-size: 0.75rem;');
    expect(rule).toContain('background: rgba(16, 185, 129, 0.14);');
    expect(rule).toContain('border: 1px solid rgba(16, 185, 129, 0.3);');
    expect(rule).toContain('border-radius: 9999px;');
  });

  it('compose .zv-mono-chip on the badge-new element', () => {
    expect(tokenCalc).toContain('class="badge-new zv-mono-chip"');
  });

  it('control-label keeps display + font-size and drops the three shared lines', () => {
    const rule = extractRule(tokenCalc, '.control-label');
    expect(rule, '.control-label rule missing').not.toBeNull();
    expect(rule).toContain('display: block;');
    expect(rule).toContain('font-size: 0.8125rem;');
    expect(rule).not.toContain('font-weight: 600;');
    expect(rule).not.toContain('color: #cbd5e1;');
    expect(rule).not.toContain('margin-bottom: 0.5rem;');
  });

  it('control-group label still carries its full inline styling (untouched)', () => {
    const rule = extractRule(tokenCalc, '.control-group label');
    expect(rule, '.control-group label rule missing').not.toBeNull();
    expect(rule).toContain('font-weight: 600;');
    expect(rule).toContain('color: #cbd5e1;');
    expect(rule).toContain('margin-bottom: 0.5rem;');
  });

  it('compose .zv-section-title on the control-label element', () => {
    expect(tokenCalc).toContain('class="control-label zv-section-title"');
  });
});
