import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import sharp from 'sharp';
import type { TestCase, TestResult, FullResult } from '@playwright/test/reporter';
import { makePng } from '../helpers/make-png.js';
import { removeIfExists } from '../helpers/tmp-dir.js';
import { ZeroVisualReporter } from '../../src/reporter/playwright-reporter.js';
import { TriagePayloadSchema } from '../../src/core/schema.js';

describe('ZeroVisual Playwright Reporter Aggregation', () => {
  const testOutputDir = path.resolve(process.cwd(), './test-results-reporter-test');

  beforeEach(() => {
    removeIfExists(testOutputDir);
  });

  afterEach(() => {
    removeIfExists(testOutputDir);
  });

  async function createSyntheticDiffPng(): Promise<Buffer> {
    const base = await makePng(800, 600, { r: 255, g: 255, b: 255 });
    const redDiff = await makePng(100, 50, { r: 255, g: 0, b: 0 });

    return sharp(base)
      .composite([{ input: redDiff, left: 100, top: 150 }])
      .png()
      .toBuffer();
  }

  function createMockTestCase(
    titlePath: string[],
    projectName: string,
    viewport = { width: 1280, height: 720 }
  ): TestCase {
    return {
      titlePath: () => titlePath,
      location: { file: 'tests/visual/checkout.spec.ts', line: 10, column: 1 },
      parent: {
        project: () => ({
          name: projectName,
          use: { viewport }
        })
      }
    } as unknown as TestCase;
  }

  function createMockTestResult(status: 'passed' | 'failed', diffBuffer?: Buffer): TestResult {
    return {
      status,
      attachments: diffBuffer
        ? [
            {
              name: 'checkout-diff.png',
              contentType: 'image/png',
              body: diffBuffer
            }
          ]
        : []
    } as unknown as TestResult;
  }

  it('Zero-Token Law: should do zero work and generate no output when tests pass', async () => {
    const reporter = new ZeroVisualReporter({ outputDir: testOutputDir });
    const mockTest = createMockTestCase(['spec.ts', 'Checkout', 'button visual test'], 'Desktop Chrome');
    const mockResult = createMockTestResult('passed');

    await reporter.onTestEnd(mockTest, mockResult);
    await reporter.onEnd({ status: 'passed' } as FullResult);

    expect(reporter.getAggregatedFailures().size).toBe(0);
    const outputFile = path.join(testOutputDir, 'triage-ready.json');
    expect(fs.existsSync(outputFile)).toBe(false);
  });

  it('should aggregate multi-viewport failures (Desktop Chrome + Mobile Safari) into a single testId', async () => {
    const reporter = new ZeroVisualReporter({
      outputDir: testOutputDir,
      targetProvider: 'anthropic'
    });

    const diffBuffer = await createSyntheticDiffPng();
    const commonTitlePath = ['checkout.spec.ts', 'Checkout Flow', 'Header and CTA alignment'];

    // 1. Desktop failure
    const desktopTest = createMockTestCase(commonTitlePath, 'Desktop Chrome', { width: 1920, height: 1080 });
    const desktopResult = createMockTestResult('failed', diffBuffer);
    await reporter.onTestEnd(desktopTest, desktopResult);

    // 2. Mobile failure for the same test
    const mobileTest = createMockTestCase(commonTitlePath, 'Mobile Safari', { width: 375, height: 667 });
    const mobileResult = createMockTestResult('failed', diffBuffer);
    await reporter.onTestEnd(mobileTest, mobileResult);

    // 3. Test run ends
    await reporter.onEnd({ status: 'failed' } as FullResult);

    const outputFile = path.join(testOutputDir, 'triage-ready.json');
    expect(fs.existsSync(outputFile)).toBe(true);

    const content = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
    const validated = TriagePayloadSchema.parse(content);

    expect(validated.mode).toBe('regression');
    expect(validated.targetProvider).toBe('anthropic');
    expect(validated.tileDimensions).toEqual({ maxWidth: 504, maxHeight: 504 });
    expect(validated.failures).toHaveLength(1);

    const failure = validated.failures[0]!;
    expect(failure.testId).toBe('checkout-flow-header-and-cta-alignment');
    expect(failure.testTitle).toBe('Checkout Flow > Header and CTA alignment');
    expect(failure.viewports).toHaveLength(2);

    expect(failure.viewports[0]?.project).toBe('Desktop Chrome');
    expect(failure.viewports[0]?.viewport).toEqual({ width: 1920, height: 1080 });
    expect(failure.viewports[0]?.images.diffBase64).toMatch(/^data:image\/webp;base64,/);
    // No companion attachments provided: actual/expected fields stay undefined
    expect(failure.viewports[0]?.images.actualBase64).toBeUndefined();
    expect(failure.viewports[0]?.images.expectedBase64).toBeUndefined();

    expect(failure.viewports[1]?.project).toBe('Mobile Safari');
    expect(failure.viewports[1]?.viewport).toEqual({ width: 375, height: 667 });
    expect(failure.viewports[1]?.images.diffBase64).toMatch(/^data:image\/webp;base64,/);
  });

  it('waits for unawaited onTestEnd calls before writing the triage payload', async () => {
    const reporter = new ZeroVisualReporter({ outputDir: testOutputDir });
    const diff = await createSyntheticDiffPng();
    const title = ['checkout.spec.ts', 'Checkout', 'Visual regression'];
    const desktop = reporter.onTestEnd(createMockTestCase(title, 'Desktop'), createMockTestResult('failed', diff));
    const mobile = reporter.onTestEnd(createMockTestCase(title, 'Mobile'), createMockTestResult('failed', diff));

    // Playwright awaits onEnd, but does not await onTestEnd.
    await reporter.onEnd({ status: 'failed' } as FullResult);
    const outputFile = path.join(testOutputDir, 'triage-ready.json');
    const content = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf-8') : null;
    // Drain the original promises even on the unfixed reporter so cleanup is safe.
    await Promise.all([desktop, mobile]);
    expect(content).not.toBeNull();
    const payload = TriagePayloadSchema.parse(JSON.parse(content!));
    expect(payload.failures).toHaveLength(1);
    expect(payload.failures[0]!.viewports.map(view => view.project).sort()).toEqual(['Desktop', 'Mobile']);
  });

  it('writes the valid failure when another diff cannot be decoded', async () => {
    const reporter = new ZeroVisualReporter({ outputDir: testOutputDir });
    const diff = await createSyntheticDiffPng();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tasks = [
      reporter.onTestEnd(
        createMockTestCase(['checkout.spec.ts', 'Unreadable diff'], 'Desktop'),
        createMockTestResult('failed', Buffer.from('invalid PNG'))
      ),
      reporter.onTestEnd(
        createMockTestCase(['checkout.spec.ts', 'Readable diff'], 'Desktop'),
        createMockTestResult('failed', diff)
      )
    ];

    try {
      await expect(reporter.onEnd({ status: 'failed' } as FullResult)).resolves.toBeUndefined();
      const content = fs.readFileSync(path.join(testOutputDir, 'triage-ready.json'), 'utf-8');
      const payload = TriagePayloadSchema.parse(JSON.parse(content));
      expect(payload.failures.map(failure => failure.testId)).toEqual(['readable-diff']);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.allSettled(tasks);
      warn.mockRestore();
    }
  });

  it('should ingest authentic AOM and computed styles from zerovisual-context.json attachment', async () => {
    const reporter = new ZeroVisualReporter({
      outputDir: testOutputDir,
      targetProvider: 'openai'
    });

    const diffBuffer = await createSyntheticDiffPng();
    const testTitlePath = ['app.spec.ts', 'Pricing Page', 'Card Alignment'];
    const mockTest = createMockTestCase(testTitlePath, 'Desktop Chrome');

    const contextPayload = {
      selector: 'div.pricing-card',
      ariaSnapshot: '- heading "Enterprise Tier" [level=2]\n- button "Contact Sales"',
      computedStyles: {
        display: 'flex',
        padding: '24px',
        backgroundColor: 'rgb(15, 23, 42)'
      },
      heuristicViolations: [
        {
          rule: 'SPACING_GRID',
          element: 'div.pricing-card',
          expected: 'multiples of 4px/8px',
          actual: 'margin: 13px'
        }
      ]
    };

    const mockResult = {
      status: 'failed',
      attachments: [
        {
          name: 'card-diff.png',
          contentType: 'image/png',
          body: diffBuffer
        },
        {
          name: 'zerovisual-context.json',
          contentType: 'application/json',
          body: Buffer.from(JSON.stringify(contextPayload))
        }
      ]
    } as unknown as TestResult;

    await reporter.onTestEnd(mockTest, mockResult);
    await reporter.onEnd({ status: 'failed' } as FullResult);

    const outputFile = path.join(testOutputDir, 'triage-ready.json');
    expect(fs.existsSync(outputFile)).toBe(true);

    const content = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
    const failure = content.failures[0]!;

    expect(failure.selector).toBe('div.pricing-card');
    expect(failure.viewports[0]?.ariaSnapshot).toContain('Enterprise Tier');
    expect(failure.viewports[0]?.computedStyles.display).toBe('flex');
    expect(failure.viewports[0]?.computedStyles.backgroundColor).toBe('rgb(15, 23, 42)');
    expect(failure.designContext?.heuristicViolations).toHaveLength(1);
    expect(failure.designContext?.heuristicViolations[0]?.rule).toBe('SPACING_GRID');
  });

  async function createSolidPng(color: { r: number; g: number; b: number }): Promise<Buffer> {
    return makePng(320, 240, color);
  }

  it('should discover, optimize, and persist actual/expected companion attachments', async () => {
    const reporter = new ZeroVisualReporter({ outputDir: testOutputDir });
    const diffBuffer = await createSyntheticDiffPng();
    const actualBuffer = await createSolidPng({ r: 0, g: 200, b: 0 });
    const expectedBuffer = await createSolidPng({ r: 0, g: 0, b: 200 });
    const mockTest = createMockTestCase(
      ['checkout.spec.ts', 'Checkout Flow', 'Header and CTA alignment'],
      'Desktop Chrome'
    );
    const mockResult = {
      status: 'failed',
      attachments: [
        { name: 'checkout-diff.png', contentType: 'image/png', body: diffBuffer },
        { name: 'checkout-actual.png', contentType: 'image/png', body: actualBuffer },
        { name: 'checkout-expected.png', contentType: 'image/png', body: expectedBuffer }
      ]
    } as unknown as TestResult;

    await reporter.onTestEnd(mockTest, mockResult);
    await reporter.onEnd({ status: 'failed' } as FullResult);

    const content = JSON.parse(fs.readFileSync(path.join(testOutputDir, 'triage-ready.json'), 'utf-8'));
    // Whole payload must still validate against the canonical schema
    TriagePayloadSchema.parse(content);

    const images = content.failures[0]!.viewports[0]!.images;
    expect(images.actualBase64).toMatch(/^data:image\/webp;base64,/);
    expect(images.expectedBase64).toMatch(/^data:image\/webp;base64,/);
    // Distinct source images must produce distinct optimized payloads
    expect(images.actualBase64).not.toBe(images.expectedBase64);
    // Companion artifacts are named ${baseName}-${suffix}.webp and actually written to disk
    expect(images.actualImagePath).toBe(
      path.join(testOutputDir, 'artifacts', 'checkout-flow-header-and-cta-alignment-desktop-chrome-actual.webp')
    );
    expect(images.expectedImagePath).toBe(
      path.join(testOutputDir, 'artifacts', 'checkout-flow-header-and-cta-alignment-desktop-chrome-expected.webp')
    );
    expect(images.actualImagePath).toMatch(/-actual\.webp$/);
    expect(images.expectedImagePath).toMatch(/-expected\.webp$/);
    expect(fs.existsSync(images.actualImagePath)).toBe(true);
    expect(fs.existsSync(images.expectedImagePath)).toBe(true);
  });

  it('should discover bare actual.png names and skip companion attachments without body or path', async () => {
    const reporter = new ZeroVisualReporter({ outputDir: testOutputDir });
    const diffBuffer = await createSyntheticDiffPng();
    const actualBuffer = await createSolidPng({ r: 0, g: 200, b: 0 });
    const mockTest = createMockTestCase(['app.spec.ts', 'Pricing Page', 'Card Alignment'], 'Desktop Chrome');
    const mockResult = {
      status: 'failed',
      attachments: [
        { name: 'card-diff.png', contentType: 'image/png', body: diffBuffer },
        // Bare 'actual.png' (no prefix) must still be discovered
        { name: 'actual.png', contentType: 'image/png', body: actualBuffer },
        // 'expected.png' with neither body nor path: nothing to read, must be skipped gracefully
        { name: 'expected.png', contentType: 'image/png' }
      ]
    } as unknown as TestResult;

    await reporter.onTestEnd(mockTest, mockResult);
    await reporter.onEnd({ status: 'failed' } as FullResult);

    const content = JSON.parse(fs.readFileSync(path.join(testOutputDir, 'triage-ready.json'), 'utf-8'));
    TriagePayloadSchema.parse(content);

    const images = content.failures[0]!.viewports[0]!.images;
    expect(images.actualBase64).toMatch(/^data:image\/webp;base64,/);
    expect(images.actualImagePath).toBe(
      path.join(testOutputDir, 'artifacts', 'pricing-page-card-alignment-desktop-chrome-actual.webp')
    );
    expect(fs.existsSync(images.actualImagePath)).toBe(true);
    // Unreadable expected attachment: fields stay undefined, payload still valid
    expect(images.expectedBase64).toBeUndefined();
    expect(images.expectedImagePath).toBeUndefined();
  });

  it('should discover a bare diff.png attachment name with the simplified predicate', async () => {
    const reporter = new ZeroVisualReporter({ outputDir: testOutputDir });
    const diffBuffer = await createSyntheticDiffPng();
    const mockTest = createMockTestCase(['app.spec.ts', 'Pricing Page', 'Card Alignment'], 'Desktop Chrome');
    const mockResult = {
      status: 'failed',
      attachments: [{ name: 'diff.png', contentType: 'image/png', body: diffBuffer }]
    } as unknown as TestResult;

    await reporter.onTestEnd(mockTest, mockResult);
    await reporter.onEnd({ status: 'failed' } as FullResult);

    const content = JSON.parse(fs.readFileSync(path.join(testOutputDir, 'triage-ready.json'), 'utf-8'));
    TriagePayloadSchema.parse(content);
    expect(content.failures).toHaveLength(1);
    expect(content.failures[0]!.viewports[0]!.images.diffBase64).toMatch(/^data:image\/webp;base64,/);
  });
});
