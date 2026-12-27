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
});
