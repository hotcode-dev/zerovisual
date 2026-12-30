import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser } from '@playwright/test';
import { auditPageHeuristics } from '../../src/core/dom-extractor.js';

/**
 * Regression for zf-hdz-0c386bf8: an element id containing a double quote
 * (valid per HTML5) crashed the whole design-qa run. The pre-fix
 * collectAccessibility interpolated the id raw into
 * `document.querySelector('label[for="…"]')`, building an invalid selector
 * that threw a SyntaxError inside the page realm. The fix resolves the
 * association via `el.labels` instead — this test proves, in real Chromium,
 * that (a) the audit no longer crashes and (b) the label association still
 * resolves through the native DOM API.
 */
describe('REGRESSION (zf-hdz-0c386bf8): quote-containing id (real Chromium)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 30_000);

  afterAll(async () => {
    await browser.close();
  });

  it('auditPageHeuristics does not crash and resolves label[for] association for an id containing a double quote', async () => {
    // Exact reproduction from the defect report.
    const page = await browser.newPage();
    await page.setContent('<label for=\'we"ird\'>Label</label><input id=\'we"ird\' value="t">');
    try {
      const { elementsData } = await auditPageHeuristics(page, { isMobileViewport: false });
      const input = elementsData.find(e => e.tagName === 'input');
      expect(input).toBeDefined();
      expect(input!.accessibility?.hasAssociatedLabel).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('hasAssociatedLabel stays false for a quote-containing id with no label (not a blanket true)', async () => {
    const page = await browser.newPage();
    await page.setContent('<input id=\'we"ird\' value="t">');
    try {
      const { elementsData } = await auditPageHeuristics(page, { isMobileViewport: false });
      const input = elementsData.find(e => e.tagName === 'input');
      expect(input).toBeDefined();
      expect(input!.accessibility?.hasAssociatedLabel).toBe(false);
    } finally {
      await page.close();
    }
  }, 30_000);
});
