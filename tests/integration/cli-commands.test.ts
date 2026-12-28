import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import sharp from 'sharp';
import { makePng } from '../helpers/make-png.js';
import { removeIfExists } from '../helpers/tmp-dir.js';
import { runRegressionCommand } from '../../src/cli/commands/regression.js';
import { runDesignQaCommand } from '../../src/cli/commands/design-qa.js';
import { runEstimateCommand } from '../../src/cli/commands/estimate.js';
import { TriagePayloadSchema } from '../../src/core/schema.js';

describe('ZeroVisual CLI Commands Integration', () => {
  const cliOutputDir = path.resolve(process.cwd(), './test-results-cli-test');

  beforeEach(() => {
    removeIfExists(cliOutputDir);
  });

  afterEach(() => {
    removeIfExists(cliOutputDir);
  });

  describe('runRegressionCommand', () => {
    it('should consume zero tokens and return empty payload when no diffs found', async () => {
      const emptyDir = path.join(cliOutputDir, 'empty-results');
      fs.mkdirSync(emptyDir, { recursive: true });

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const payload = await runRegressionCommand({
        inputDir: emptyDir,
        outputDir: cliOutputDir,
        provider: 'gemini',
        lowTokenMode: true
      });

      expect(payload.mode).toBe('regression');
      expect(payload.failures).toHaveLength(0);
      expect(payload.tileDimensions).toEqual({ maxWidth: 384, maxHeight: 384 });
      // Existing-but-empty dir is a genuine clean result: keeps the current message, exits 0.
      expect(logSpy).toHaveBeenCalledWith(
        `[ZeroVisual] No visual diff files (*-diff.png) found in ${emptyDir}. Zero tokens consumed.`
      );
      logSpy.mockRestore();
    });

    it('should throw a loud error when the --input directory does not exist (fail loudly, no false-green)', async () => {
      const missingDir = path.join(cliOutputDir, 'does-not-exist');

      await expect(
        runRegressionCommand({
          inputDir: missingDir,
          outputDir: cliOutputDir,
          provider: 'openai'
        })
      ).rejects.toThrow(`[ZeroVisual] --input path does not exist: ${missingDir}`);

      // No payload file and no artifacts dir are written on the failure path.
      expect(fs.existsSync(path.join(cliOutputDir, 'triage-ready.json'))).toBe(false);
      expect(fs.existsSync(path.join(cliOutputDir, 'artifacts'))).toBe(false);
    });

    it('should find diffs, crop them, downscale them, and produce valid triage-ready.json', async () => {
      const fixtureDir = path.join(cliOutputDir, 'my-test-Desktop-Chrome');
      fs.mkdirSync(fixtureDir, { recursive: true });

      const base = await makePng(600, 400, { r: 255, g: 255, b: 255 });
      const red = await makePng(80, 40, { r: 255, g: 0, b: 0 });

      const diffImg = await sharp(base)
        .composite([{ input: red, left: 100, top: 100 }])
        .png()
        .toBuffer();

      fs.writeFileSync(path.join(fixtureDir, 'button-diff.png'), diffImg);

      const payload = await runRegressionCommand({
        inputDir: cliOutputDir,
        outputDir: cliOutputDir,
        provider: 'openai'
      });

      expect(payload.failures).toHaveLength(1);
      const outputFile = path.join(cliOutputDir, 'triage-ready.json');
      expect(fs.existsSync(outputFile)).toBe(true);

      const content = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
      const parsed = TriagePayloadSchema.parse(content);
      expect(parsed.mode).toBe('regression');
      expect(parsed.failures[0]?.viewports[0]?.images.diffBase64).toMatch(/^data:image\/webp;base64,/);
      const diffImgPath = parsed.failures[0]?.viewports[0]?.images.diffImagePath;
      expect(diffImgPath).toBeDefined();
      expect(fs.existsSync(diffImgPath!)).toBe(true);
    });

    it('should discover a bare diff.png file (no test-name prefix) with the simplified predicate', async () => {
      const fixtureDir = path.join(cliOutputDir, 'my-test-Desktop-Chrome');
      fs.mkdirSync(fixtureDir, { recursive: true });

      const base = await makePng(600, 400, { r: 255, g: 255, b: 255 });
      const red = await makePng(80, 40, { r: 255, g: 0, b: 0 });

      const diffImg = await sharp(base)
        .composite([{ input: red, left: 100, top: 100 }])
        .png()
        .toBuffer();

      fs.writeFileSync(path.join(fixtureDir, 'diff.png'), diffImg);

      const payload = await runRegressionCommand({
        inputDir: cliOutputDir,
        outputDir: cliOutputDir,
        provider: 'openai'
      });

      expect(payload.failures).toHaveLength(1);
      const content = JSON.parse(fs.readFileSync(path.join(cliOutputDir, 'triage-ready.json'), 'utf-8'));
      TriagePayloadSchema.parse(content);
      expect(content.failures[0]?.viewports[0]?.images.diffBase64).toMatch(/^data:image\/webp;base64,/);
    });

    it('writes the payload to an exact .json file path, creating parent dirs and no nested triage-ready.json directory', async () => {
      const inputRoot = path.join(cliOutputDir, 'filemode-input');
      const fixtureDir = path.join(inputRoot, 'button-Desktop-Chrome');
      fs.mkdirSync(fixtureDir, { recursive: true });

      const base = await makePng(600, 400, { r: 255, g: 255, b: 255 });
      const red = await makePng(80, 40, { r: 255, g: 0, b: 0 });
      const diffImg = await sharp(base)
        .composite([{ input: red, left: 100, top: 100 }])
        .png()
        .toBuffer();
      fs.writeFileSync(path.join(fixtureDir, 'button-diff.png'), diffImg);

      // A .json output path whose parent directories do not exist yet.
      const outputFile = path.join(cliOutputDir, 'filemode-out', 'nested', 'triage-ready.json');

      await runRegressionCommand({
        inputDir: inputRoot,
        outputDir: outputFile,
        provider: 'openai'
      });

      // Payload lands at exactly the given path (a file, not a directory).
      expect(fs.existsSync(outputFile)).toBe(true);
      expect(fs.statSync(outputFile).isFile()).toBe(true);

      // The old buggy behavior nested the payload under a same-named directory.
      expect(fs.existsSync(path.join(outputFile, 'triage-ready.json'))).toBe(false);

      // Parent dirs created; WebP artifacts under <dirname>/artifacts/.
      const artifactsDir = path.join(path.dirname(outputFile), 'artifacts');
      expect(fs.existsSync(artifactsDir)).toBe(true);
      expect(fs.readdirSync(artifactsDir).some(f => f.endsWith('.webp'))).toBe(true);

      const content = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
      TriagePayloadSchema.parse(content);
    });

    it('writes no output file in file-path mode when there are no diffs (empty early-return)', async () => {
      const emptyDir = path.join(cliOutputDir, 'filemode-empty-input');
      fs.mkdirSync(emptyDir, { recursive: true });

      const outputFile = path.join(cliOutputDir, 'filemode-empty-out', 'triage-ready.json');

      const payload = await runRegressionCommand({
        inputDir: emptyDir,
        outputDir: outputFile,
        provider: 'openai'
      });

      expect(payload.failures).toHaveLength(0);
      // Empty early-return must not write the payload file or create its parent dir.
      expect(fs.existsSync(outputFile)).toBe(false);
      expect(fs.existsSync(path.dirname(outputFile))).toBe(false);
    });
  });

  describe('runEstimateCommand', () => {
    it('should calculate raw vs optimized token costs accurately', () => {
      const summary = runEstimateCommand({
        width: 1920,
        height: 1080,
        provider: 'anthropic',
        json: true
      });
      expect(summary.provider).toBe('anthropic');
      expect(summary.originalResolution).toBe('1920x1080');
      expect(summary.optimizedTokens).toBeLessThan(summary.originalTokens);
      expect(summary.tileDimensions).toEqual({ maxWidth: 504, maxHeight: 504 });
    });
  });

  describe('runDesignQaCommand with mock browser', () => {
    it('should execute design-qa audit and write design-qa-ready.json', async () => {
      const mockScreenshotBuffer = await makePng(800, 600, { r: 240, g: 240, b: 240 });

      // Mock Page
      const mockPage = {
        goto: async () => {},
        evaluate: async (_fn: any, args: any) => {
          // If captureDomContext (has selector property)
          if (args?.selector !== undefined) {
            return {
              resolvedSelector: 'body',
              tagName: 'body',
              computedStyles: { display: 'block' },
              boundingBox: { x: 0, y: 0, width: 800, height: 600 }
            };
          }
          // If auditPageHeuristics
          return [
            {
              selector: 'button#cta',
              tagName: 'button',
              isInteractive: true,
              computedStyles: {
                color: 'rgb(255, 255, 255)',
                backgroundColor: 'rgb(0, 102, 204)',
                padding: '13px', // Off-grid!
                fontSize: '16px',
                lineHeight: '24px'
              },
              boundingBox: { x: 50, y: 50, width: 36, height: 36 } // Smaller than 44x44 on mobile!
            }
          ];
        },
        locator: () => ({
          first: () => ({
            ariaSnapshot: async () => '- region "Main Content"'
          }),
          ariaSnapshot: async () => '- region "Main Content"'
        }),
        screenshot: async () => mockScreenshotBuffer,
        close: async () => {}
      };

      // Mock Browser
      const mockBrowser = {
        newPage: async () => mockPage,
        close: async () => {}
      };

      const penpotSvg = `
        <svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
          <rect id="cta" fill="#0066cc" rx="8" />
        </svg>
      `;
      const penpotFile = path.join(cliOutputDir, 'tokens.svg');
      fs.mkdirSync(cliOutputDir, { recursive: true });
      fs.writeFileSync(penpotFile, penpotSvg, 'utf-8');

      const payload = await runDesignQaCommand({
        url: 'http://localhost:3000',
        penpotPath: penpotFile,
        outputDir: cliOutputDir,
        provider: 'anthropic',
        browserInstance: mockBrowser as any
      });

      expect(payload.mode).toBe('design-qa');
      expect(payload.targetProvider).toBe('anthropic');
      expect(payload.failures).toHaveLength(1);

      const audit = payload.failures[0]!;
      expect(audit.designContext?.heuristicViolations.length).toBeGreaterThan(0);

      const outputFile = path.join(cliOutputDir, 'design-qa-ready.json');
      expect(fs.existsSync(outputFile)).toBe(true);

      const fileContent = JSON.parse(fs.readFileSync(outputFile, 'utf-8'));
      const validated = TriagePayloadSchema.parse(fileContent);
      expect(validated.mode).toBe('design-qa');
      const vpDiffPath = validated.failures[0]?.viewports[0]?.images.diffImagePath;
      expect(vpDiffPath).toBeDefined();
      expect(fs.existsSync(vpDiffPath!)).toBe(true);

      // Should also generate clustered 1-tile violation crops and link cropImagePath + suggestedCommand
      const vpCrops = validated.failures[0]?.viewports[0]?.violationCrops;
      expect(vpCrops).toBeDefined();
      expect(vpCrops!.length).toBeGreaterThan(0);
      expect(fs.existsSync(vpCrops![0]!.imagePath)).toBe(true);
      expect(audit.designContext?.heuristicViolations[0]?.suggestedCommand).toBeDefined();
      expect(audit.designContext?.heuristicViolations[0]?.cropImagePath).toBeDefined();
    });

    it('should abort loudly when navigation fails after both goto attempts (unreachable URL, no false-green)', async () => {
      let gotoAttempts = 0;
      const mockPage = {
        goto: async () => {
          gotoAttempts++;
          throw new Error('net::ERR_CONNECTION_REFUSED');
        },
        close: async () => {}
      };
      const mockBrowser = {
        newPage: async () => mockPage,
        close: async () => {}
      };
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(
        runDesignQaCommand({
          url: 'http://localhost:1',
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: mockBrowser as any
        })
      ).rejects.toThrow(
        '[ZeroVisual] design-qa: failed to navigate to http://localhost:1 (net::ERR_CONNECTION_REFUSED) — audit aborted'
      );

      // Both the `load` and the `domcontentloaded` fallback were attempted before aborting.
      expect(gotoAttempts).toBe(2);
      // No payload file and no success JSON: the audit aborted before any output.
      expect(fs.existsSync(path.join(cliOutputDir, 'design-qa-ready.json'))).toBe(false);
      expect(logSpy).not.toHaveBeenCalled();
      logSpy.mockRestore();
    });

    it('should abort loudly when an explicit --penpot file does not exist (fail loudly, no false-clean audit)', async () => {
      fs.mkdirSync(cliOutputDir, { recursive: true });
      const missingPenpot = path.join(cliOutputDir, 'typo-tokens.svg');

      // The guard must abort before any browser/page interaction: if the command
      // ever reaches newPage, this mock fails the test loudly instead of passing.
      const guardTripBrowser = {
        newPage: async () => {
          throw new Error('design-qa reached the browser despite a missing --penpot path');
        },
        close: async () => {}
      };
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(
        runDesignQaCommand({
          url: 'http://localhost:3000',
          penpotPath: missingPenpot,
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: guardTripBrowser as any
        })
      ).rejects.toThrow(`[ZeroVisual] --penpot path does not exist: ${missingPenpot}`);

      // No payload file, no artifacts dir, and no success JSON on the failure path.
      expect(fs.existsSync(path.join(cliOutputDir, 'design-qa-ready.json'))).toBe(false);
      expect(fs.existsSync(path.join(cliOutputDir, 'artifacts'))).toBe(false);
      expect(logSpy).not.toHaveBeenCalled();
      logSpy.mockRestore();
    });

    it('should abort loudly when an explicit --designMd file does not exist (fail loudly, no false-clean audit)', async () => {
      fs.mkdirSync(cliOutputDir, { recursive: true });
      const missingDesignMd = path.join(cliOutputDir, 'typo-DESIGN.md');

      const guardTripBrowser = {
        newPage: async () => {
          throw new Error('design-qa reached the browser despite a missing --designMd path');
        },
        close: async () => {}
      };
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(
        runDesignQaCommand({
          url: 'http://localhost:3000',
          designMdPath: missingDesignMd,
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: guardTripBrowser as any
        })
      ).rejects.toThrow(`[ZeroVisual] --designMd path does not exist: ${missingDesignMd}`);

      expect(fs.existsSync(path.join(cliOutputDir, 'design-qa-ready.json'))).toBe(false);
      expect(fs.existsSync(path.join(cliOutputDir, 'artifacts'))).toBe(false);
      expect(logSpy).not.toHaveBeenCalled();
      logSpy.mockRestore();
    });

    it('keeps the omitted --designMd auto-discovery fallback unchanged: no DESIGN.md candidate means no drift check and a clean exit', async () => {
      // Hermetic: point process.cwd() at an empty workspace so none of the
      // auto-discovery candidates (DESIGN.md, .impeccable/DESIGN.md,
      // docs/DESIGN.md) exist regardless of the repo's working tree. The
      // absolute outputDir keeps design-qa's own cwd-relative resolution inert.
      const emptyWorkspace = path.join(cliOutputDir, 'empty-workspace');
      fs.mkdirSync(emptyWorkspace, { recursive: true });
      const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(emptyWorkspace);

      const mockScreenshotBuffer = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const mockPage = {
        goto: async () => {},
        evaluate: async (_fn: any, args: any) => {
          // captureDomContext passes a selector; auditPageHeuristics does not.
          if (args?.selector !== undefined) {
            return {
              resolvedSelector: 'body',
              tagName: 'body',
              computedStyles: { display: 'block' },
              boundingBox: { x: 0, y: 0, width: 800, height: 600 }
            };
          }
          return [];
        },
        screenshot: async () => mockScreenshotBuffer,
        close: async () => {}
      };
      const mockBrowser = {
        newPage: async () => mockPage,
        close: async () => {}
      };
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      try {
        const payload = await runDesignQaCommand({
          url: 'http://localhost:3000',
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: mockBrowser as any
        });

        expect(payload.mode).toBe('design-qa');
        // No explicit design input -> no drift check: penpot deltas empty and
        // designMdDeltas omitted from the payload (empty-delta contract).
        expect(payload.failures[0]?.designContext?.penpotDeltas).toEqual([]);
        expect(payload.failures[0]?.designContext?.designMdDeltas).toBeUndefined();
        // The audit still completes and writes the payload (exit 0 path).
        expect(fs.existsSync(path.join(cliOutputDir, 'design-qa-ready.json'))).toBe(true);
        expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('DESIGN.md deltas: 0'));
      } finally {
        cwdSpy.mockRestore();
        logSpy.mockRestore();
      }
    });
  });

  describe('runDesignQaCommand multi-URL site-wide audit (Increment 1)', () => {
    // A violation-producing element so auditPageHeuristics emits heuristic
    // violations + clustered crops (off-grid 13px padding, 36x36 tap target).
    const violationElement = {
      selector: 'button#cta',
      tagName: 'button',
      isInteractive: true,
      computedStyles: {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(0, 102, 204)',
        padding: '13px',
        fontSize: '16px',
        lineHeight: '24px'
      },
      boundingBox: { x: 50, y: 50, width: 36, height: 36 }
    };

    /**
     * Mock browser that audits N pages. `failUrls` makes goto throw for those
     * URLs (after both navigation attempts) so partial-failure paths are
     * exercisable. `gotoAttemptsByPage` records how many times each URL was
     * attempted so the two-attempt navigation contract is assertable.
     */
    function makeMock(opts: { failUrls?: Set<string>; screenshot: Buffer }) {
      const gotoAttemptsByPage: Record<string, number> = {};
      const browser = {
        newPage: async () => {
          return {
            goto: async (url: string) => {
              gotoAttemptsByPage[url] = (gotoAttemptsByPage[url] ?? 0) + 1;
              if (opts.failUrls?.has(url)) throw new Error('net::ERR_CONNECTION_REFUSED');
            },
            evaluate: async (_fn: any, args: any) => {
              if (args?.selector !== undefined) {
                return {
                  resolvedSelector: 'body',
                  tagName: 'body',
                  computedStyles: { display: 'block' },
                  boundingBox: { x: 0, y: 0, width: 800, height: 600 }
                };
              }
              return [violationElement];
            },
            locator: () => ({
              first: () => ({ ariaSnapshot: async () => '- region "Main Content"' }),
              ariaSnapshot: async () => '- region "Main Content"'
            }),
            screenshot: async () => opts.screenshot,
            close: async () => {}
          };
        },
        close: async () => {}
      };
      return { browser, gotoAttemptsByPage };
    }

    it('audits 2 URLs in one run: one FailureEntry per page, per-page artifacts, aggregated counts', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const payload = await runDesignQaCommand({
        url: ['http://alpha.test', 'http://beta.test'],
        outputDir: cliOutputDir,
        provider: 'openai',
        browserInstance: browser as any
      });

      expect(payload.mode).toBe('design-qa');
      expect(payload.failures).toHaveLength(2);

      const [first, second] = payload.failures;
      expect(first!.filePath).toBe('http://alpha.test');
      expect(second!.filePath).toBe('http://beta.test');
      expect(first!.testId).toBe('design-qa-http-alpha-test');
      expect(second!.testId).toBe('design-qa-http-beta-test');
      expect(first!.testId).not.toBe(second!.testId);
      // Each page carries its own viewports + violations.
      expect(first!.viewports).toHaveLength(2);
      expect(second!.viewports).toHaveLength(2);
      expect(first!.designContext?.heuristicViolations.length).toBeGreaterThan(0);
      expect(second!.designContext?.heuristicViolations.length).toBeGreaterThan(0);

      // Per-page artifact files exist with page-scoped names (no collisions).
      const artifactsDir = path.join(cliOutputDir, 'artifacts');
      expect(fs.existsSync(path.join(artifactsDir, 'design-qa-http-alpha-test-desktop.webp'))).toBe(true);
      expect(fs.existsSync(path.join(artifactsDir, 'design-qa-http-beta-test-desktop.webp'))).toBe(true);
      expect(fs.existsSync(path.join(artifactsDir, 'design-qa-http-alpha-test-mobile.webp'))).toBe(true);
      expect(fs.existsSync(path.join(artifactsDir, 'design-qa-http-beta-test-mobile.webp'))).toBe(true);

      // Payload still validates against the unchanged schema.
      const onDisk = JSON.parse(fs.readFileSync(path.join(cliOutputDir, 'design-qa-ready.json'), 'utf-8'));
      expect(TriagePayloadSchema.parse(onDisk).failures).toHaveLength(2);

      // Multi-target human summary lists per-page counts + site-wide total.
      const summaryLine = logSpy.mock.calls.map(c => String(c[0])).find(l => l.includes('page(s)'));
      expect(summaryLine).toContain('http://alpha.test');
      expect(summaryLine).toContain('http://beta.test');
      expect(summaryLine).toContain('Total:');
      logSpy.mockRestore();
    });

    it('single --url stays byte-for-byte backward compatible (same payload, artifact names, summary)', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const payload = await runDesignQaCommand({
        url: 'http://localhost:3000',
        outputDir: cliOutputDir,
        provider: 'openai',
        browserInstance: browser as any
      });

      expect(payload.failures).toHaveLength(1);
      expect(payload.failures[0]!.testId).toBe('design-qa-http-localhost-3000');
      expect(payload.failures[0]!.filePath).toBe('http://localhost:3000');

      const artifactsDir = path.join(cliOutputDir, 'artifacts');
      expect(fs.existsSync(path.join(artifactsDir, 'design-qa-http-localhost-3000-desktop.webp'))).toBe(true);

      // Single-target human line keeps the exact legacy format (no "page(s)"
      // multi wording); the violation count is asserted via the payload so the
      // check proves the wording/structure, not a brittle literal.
      const lines = logSpy.mock.calls.map(c => String(c[0]));
      const violationCount = payload.failures[0]!.designContext!.heuristicViolations.length;
      expect(
        lines.includes(
          `[ZeroVisual] Design QA audit complete for http://localhost:3000. Violations: ${violationCount}, Penpot deltas: 0, DESIGN.md deltas: 0. Wrote: ${path.join(
            cliOutputDir,
            'design-qa-ready.json'
          )}`
        )
      ).toBe(true);
      expect(lines.every(l => !l.includes('page(s)'))).toBe(true);
      logSpy.mockRestore();
    });

    it('one unreachable URL among valid targets: non-zero exit, per-page error line, valid page still written', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser, gotoAttemptsByPage } = makeMock({ failUrls: new Set(['http://down.test']), screenshot });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(
        runDesignQaCommand({
          url: ['http://up.test', 'http://down.test'],
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: browser as any
        })
      ).rejects.toThrow(/http:\/\/down\.test/);

      // Both navigation attempts were made for the failing URL before recording it.
      expect(gotoAttemptsByPage['http://down.test']).toBe(2);

      // The successful page's payload + artifacts are still written (partial results).
      const outputFile = path.join(cliOutputDir, 'design-qa-ready.json');
      expect(fs.existsSync(outputFile)).toBe(true);
      const onDisk = TriagePayloadSchema.parse(JSON.parse(fs.readFileSync(outputFile, 'utf-8')));
      expect(onDisk.failures).toHaveLength(1);
      expect(onDisk.failures[0]!.filePath).toBe('http://up.test');
      expect(fs.existsSync(path.join(cliOutputDir, 'artifacts', 'design-qa-http-up-test-desktop.webp'))).toBe(true);

      // No false-green success summary is emitted when a page failed.
      expect(logSpy.mock.calls.map(c => String(c[0])).some(l => l.includes('page(s)'))).toBe(false);
      logSpy.mockRestore();
    });

    it('--json multi-target shape: pages[] + totalViolations, drops top-level url and viewports', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await runDesignQaCommand({
        url: ['http://alpha.test', 'http://beta.test'],
        outputDir: cliOutputDir,
        provider: 'openai',
        json: true,
        browserInstance: browser as any
      });

      const jsonOut = JSON.parse(logSpy.mock.calls.map(c => String(c[0])).find(l => l.startsWith('{'))!);
      expect(jsonOut.status).toBe('success');
      expect(jsonOut.pages).toHaveLength(2);
      expect(jsonOut.pages.map((p: any) => p.url)).toEqual(['http://alpha.test', 'http://beta.test']);
      expect(jsonOut.pages.every((p: any) => p.status === 'ok')).toBe(true);
      expect(jsonOut.pages.every((p: any) => typeof p.violationCount === 'number')).toBe(true);
      expect(jsonOut.totalViolations).toBe(jsonOut.pages.reduce((s: number, p: any) => s + p.violationCount, 0));
      // Pinned multi-target key set: url + viewports dropped, aggregates present.
      expect(jsonOut.url).toBeUndefined();
      expect(jsonOut.viewports).toBeUndefined();
      expect(jsonOut.outputFile).toBeDefined();
      expect(jsonOut.targetProvider).toBe('openai');
      expect(jsonOut.tileDimensions).toBeDefined();
      expect(Array.isArray(jsonOut.heuristicViolations)).toBe(true);
      expect(Array.isArray(jsonOut.suggestedImpeccableCommands)).toBe(true);
      logSpy.mockRestore();
    });

    it('assigns unique testIds even when a later natural slug collides with an earlier suffixed form', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });

      // slugify collapses "http://a.com" and "http://a.com/" to the same slug, and
      // "http://a.com-2" naturally equals the second target's suffixed form.
      const payload = await runDesignQaCommand({
        url: ['http://a.com', 'http://a.com/', 'http://a.com-2'],
        outputDir: cliOutputDir,
        provider: 'openai',
        browserInstance: browser as any
      });

      expect(payload.failures).toHaveLength(3);
      const testIds = payload.failures.map(f => f.testId);
      expect(new Set(testIds).size).toBe(3); // no duplicate testIds
      expect(testIds).toEqual(['design-qa-http-a-com', 'design-qa-http-a-com-2', 'design-qa-http-a-com-2-2']);

      // No artifact filename collisions: each page wrote distinct viewport files.
      const artifactsDir = path.join(cliOutputDir, 'artifacts');
      const desktopFiles = fs.readdirSync(artifactsDir).filter(f => f.endsWith('-desktop.webp'));
      expect(new Set(desktopFiles).size).toBe(desktopFiles.length);
      expect(desktopFiles.length).toBe(3);
    });

    it('rejects a comma-containing URL segment loudly instead of silently truncating it', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });

      // "http://app/p?tags=a,b" splits to ["http://app/p?tags=a", "b"]; "b" is not
      // a parseable URL, so the run fails loudly rather than auditing a truncated
      // query and then failing on "b" (review round 0, Major #1).
      await expect(
        runDesignQaCommand({
          url: 'http://app/p?tags=a,b',
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: browser as any
        })
      ).rejects.toThrow(/invalid --url target/);
    });

    it('repeated --url flags are atomic targets: a comma inside a URL survives the split (review round 1 blocker)', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });

      // citty collects repeated --url flags into string[]; each entry must be
      // treated as ONE target and never split, so the documented escape hatch
      // for comma-containing URLs actually works. Before the fix this threw
      // "invalid --url target ... : b" — a self-contradictory dead end, because
      // the error itself advised the (broken) repeated-flag workaround.
      const payload = await runDesignQaCommand({
        url: ['http://app/p?tags=a,b', 'http://other.com'],
        outputDir: cliOutputDir,
        provider: 'openai',
        browserInstance: browser as any
      });

      expect(payload.failures).toHaveLength(2);
      expect(payload.failures[0]!.filePath).toBe('http://app/p?tags=a,b');
      expect(payload.failures[1]!.filePath).toBe('http://other.com');

      // Both pages were audited with their own per-page artifacts.
      const artifactsDir = path.join(cliOutputDir, 'artifacts');
      expect(fs.readdirSync(artifactsDir).filter(f => f.endsWith('-desktop.webp'))).toHaveLength(2);
    });

    it('throws a distinct message when --url is present but parses to no targets', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });

      await expect(
        runDesignQaCommand({
          url: ',',
          outputDir: cliOutputDir,
          provider: 'openai',
          browserInstance: browser as any
        })
      ).rejects.toThrow(/no targets after parsing/);
    });

    it('branches output format on deduped target count: duplicate URLs collapse to the single-target format', async () => {
      const screenshot = await makePng(800, 600, { r: 240, g: 240, b: 240 });
      const { browser } = makeMock({ screenshot });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const payload = await runDesignQaCommand({
        url: 'http://a.com,http://a.com',
        outputDir: cliOutputDir,
        provider: 'openai',
        browserInstance: browser as any
      });

      // Deduped to one target -> single-target format (review round 0, Nit #6).
      expect(payload.failures).toHaveLength(1);
      const lines = logSpy.mock.calls.map(c => String(c[0]));
      expect(lines.some(l => l.includes('Design QA audit complete for http://a.com.'))).toBe(true);
      expect(lines.every(l => !l.includes('page(s)'))).toBe(true);
      logSpy.mockRestore();
    });
  });
});
