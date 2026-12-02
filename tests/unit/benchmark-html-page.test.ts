import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for the htmlPage() dedup refactor in benchmark/generate-dataset.ts.
//
// 12 identical HTML document skeletons (6 cases x baseline+actual) were
// extracted into a single htmlPage(css, body) helper. These tests pin the
// invariant so a future edit cannot silently reintroduce inline DOCTYPE
// boilerplate or desync the helper's document skeleton.
//
// htmlPage is not exported and generate-dataset.ts runs on import (it launches
// Playwright), so this is a source-level guard — the same convention as
// tests/unit/benchmark-constants.test.ts.

const SRC = readRepoFile('benchmark/generate-dataset.ts');

// The exact document skeleton htmlPage() must wrap CSS + body in. This mirrors
// the helper body in generate-dataset.ts; keep in lockstep if it changes.
const SKELETON_HEAD = '<!DOCTYPE html>\n<html>\n<head>\n  <meta charset="utf-8">\n  <style>\n';
const SKELETON_MID = '\n  </style>\n</head>\n<body>\n';
const SKELETON_TAIL = '\n</body>\n</html>';

// Matches every `baselineHtml: htmlPage(css, body)` / `actualHtml: htmlPage(...)`
// call site and captures the two backtick-delimited fragments. Tolerant of
// Prettier reflow (whitespace before/after each fragment and between args).
const CALL_RE = /(?:baselineHtml|actualHtml):\s*htmlPage\(\s*`([^`]*)`\s*,\s*`([^`]*)`\s*\)/g;

function extractCalls() {
  const calls: Array<{ css: string; body: string }> = [];
  for (const m of SRC.matchAll(CALL_RE)) {
    calls.push({ css: m[1], body: m[2] });
  }
  return calls;
}

describe('benchmark htmlPage dedup (single source of document skeleton)', () => {
  it('defines the htmlPage helper with the canonical skeleton', () => {
    expect(SRC).toContain('function htmlPage(css: string, body: string): string {');
    // The helper body must assemble the canonical document skeleton.
    expect(SRC).toContain(SKELETON_HEAD);
    expect(SRC).toContain(SKELETON_MID);
    expect(SRC).toContain(SKELETON_TAIL);
  });

  it('has exactly 12 call sites (6 cases x baseline + actual)', () => {
    expect(extractCalls().length).toBe(12);
  });

  it('no inline DOCTYPE document skeleton remains unwrapped', () => {
    // The only legitimate `<!DOCTYPE html>` in the file is the one inside
    // htmlPage's own body. If someone pastes a raw document back into a
    // case, this guard fails.
    const doctypeCount = (SRC.match(/<!DOCTYPE html>/g) || []).length;
    expect(doctypeCount).toBe(1);
    // And no case assigns a raw document directly.
    expect(SRC).not.toMatch(/baselineHtml:\s*`<!DOCTYPE/);
    expect(SRC).not.toMatch(/actualHtml:\s*`<!DOCTYPE/);
  });

  it('every fragment retains its original indentation (4-space CSS, 2-space body)', () => {
    for (const { css, body } of extractCalls()) {
      expect(css.trim().length).toBeGreaterThan(0);
      expect(body.trim().length).toBeGreaterThan(0);
      // CSS fragment keeps its 4-space leading indent so the rendered HTML is
      // byte-identical to the pre-refactor template literal.
      expect(css.startsWith('    ')).toBe(true);
      // Body fragment keeps its 2-space leading indent.
      expect(body.startsWith('  ')).toBe(true);
    }
  });

  it('each fragment wraps into a well-formed document via the helper skeleton', () => {
    for (const { css, body } of extractCalls()) {
      const doc = SKELETON_HEAD + css + SKELETON_MID + body + SKELETON_TAIL;
      expect(doc).toMatch(/^<!DOCTYPE html>\n<html>\n<head>/);
      expect(doc).toMatch(/\n<\/body>\n<\/html>$/);
      // CSS lands inside <style>... and body inside <body>...
      expect(doc).toContain(`<style>\n${css}`);
      expect(doc).toContain(`<body>\n${body}`);
    }
  });

  // Concrete-output test: case 1 baseline must reconstruct byte-identically to
  // the exact pre-refactor document. This pins "the what", not just the shape.
  it('reconstructs case 1 baseline byte-identically to the original document', () => {
    const calls = extractCalls();
    // First call site in the file is case 1 baselineHtml.
    expect(calls.length).toBeGreaterThan(0);
    const { css, body } = calls[0];
    const doc = SKELETON_HEAD + css + SKELETON_MID + body + SKELETON_TAIL;

    const golden = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #fff; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 800px; }
    .logo { text-align: center; margin-bottom: 24px; }
    .logo h1 { font-size: 32px; font-weight: 400; letter-spacing: 2px; }
    .logo p { font-size: 13px; color: #555; }
    .lang-ring { width: 240px; height: 180px; border: 2px dashed #ddd; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #888; font-size: 13px; margin-bottom: 30px; }
    .search-box { display: flex; width: 540px; border: 1px solid #72777d; border-radius: 2px; }
    .search-input { flex: 1; padding: 12px 16px; border: none; font-size: 16px; outline: none; }
    .search-lang { padding: 0 12px; display: flex; align-items: center; border-left: 1px solid #c8ccd1; color: #555; font-size: 14px; }
    .search-btn { background: #36c; color: #fff; border: none; padding: 0 20px; font-weight: bold; cursor: pointer; }
    footer { margin-top: 60px; font-size: 12px; color: #72777d; }
  </style>
</head>
<body>
  <div class="logo">
    <h1>WIKIPEDIA</h1>
    <p>The Free Encyclopedia</p>
  </div>
  <div class="lang-ring">English • 日本語 • Deutsch • Français</div>
  <div class="search-box">
    <input class="search-input" placeholder="Search Wikipedia" value="Visual regression">
    <div class="search-lang">EN ▼</div>
    <button class="search-btn">Search</button>
  </div>
  <footer>Wikipedia is hosted by the Wikimedia Foundation</footer>
</body>
</html>`;

    expect(doc).toBe(golden);
  });
});
