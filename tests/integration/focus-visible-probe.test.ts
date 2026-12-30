import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser } from '@playwright/test';
import { auditPageHeuristics, captureDomContext } from '../../src/core/dom-extractor.js';
import type { HeuristicViolation } from '../../src/core/schema.js';

/**
 * Regression for zf-hdz-5d0bb4b4 (FOCUS_VISIBLE false-positives).
 *
 * The old heuristic decided FOCUS_VISIBLE from REST-STATE computed styles, but
 * Chromium computes `outline-style: none` at rest for EVERY element (the UA
 * focus ring only exists in the focused state) — so every audited
 * button/link/input was flagged as "outline removed without box-shadow ring
 * alternative". The rule is now driven by an in-browser focused-state probe
 * (`probeFocusIndicator` in dom-extractor.ts). These tests exercise the real
 * pipeline in real Chromium.
 */
describe('FOCUS_VISIBLE focused-state probe (real Chromium)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 30_000);

  afterAll(async () => {
    await browser.close();
  });

  const focusViolations = (violations: HeuristicViolation[]) => violations.filter(v => v.rule === 'FOCUS_VISIBLE');

  async function newAuditPage(html: string) {
    const page = await browser.newPage();
    await page.setContent(html);
    return page;
  }

  it('plain interactive elements at rest produce ZERO FOCUS_VISIBLE violations through auditPageHeuristics', async () => {
    // Exact reproduction from the defect report: plain <button>, <a>, <input>
    // with zero author CSS.
    const page = await newAuditPage('<button>Click</button><a href="#x">Link</a><input value="t">');
    try {
      const { heuristicViolations, elementsData } = await auditPageHeuristics(page, { isMobileViewport: false });

      // Sanity: the audit really ran over all 3 elements.
      expect(elementsData).toHaveLength(3);
      expect(focusViolations(heuristicViolations)).toHaveLength(0);

      // The probe must restore the focus state so later screenshots/captures
      // are not polluted by a lingering focus ring.
      const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? 'NONE');
      expect(activeTag).toBe('BODY');
    } finally {
      await page.close();
    }
  }, 30_000);

  it('still flags author-removed outlines as true positives (focused-state probe)', async () => {
    const page = await newAuditPage(
      '<style>.no-ring:focus { outline: none; }</style><button class="no-ring">Gone</button><button>Plain</button>'
    );
    try {
      const { heuristicViolations } = await auditPageHeuristics(page, { isMobileViewport: false });
      const focus = focusViolations(heuristicViolations);
      expect(focus).toHaveLength(1);
      expect(focus[0]!.element).toContain('no-ring');
    } finally {
      await page.close();
    }
  }, 30_000);

  it('treats a box-shadow ring on focus as a visible focus indicator', async () => {
    const page = await newAuditPage(
      '<style>.ring:focus-visible { outline: none; box-shadow: 0 0 0 3px rgb(255, 0, 0); }</style>' +
        '<button class="ring">Ring</button>'
    );
    try {
      const { heuristicViolations } = await auditPageHeuristics(page, { isMobileViewport: false });
      expect(focusViolations(heuristicViolations)).toHaveLength(0);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('captureDomContext: plain button at rest is not flagged; author-removed outline still is', async () => {
    const plain = await newAuditPage('<button>Click</button>');
    const removed = await newAuditPage('<style>button { outline: none; }</style><button>Click</button>');
    try {
      const plainRes = await captureDomContext(plain, 'button');
      expect(focusViolations(plainRes.heuristicViolations)).toHaveLength(0);

      const removedRes = await captureDomContext(removed, 'button');
      expect(focusViolations(removedRes.heuristicViolations)).toHaveLength(1);
    } finally {
      await plain.close();
      await removed.close();
    }
  }, 30_000);
});
