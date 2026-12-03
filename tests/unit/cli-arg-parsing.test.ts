import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sharp from 'sharp';
import { makePng } from '../helpers/make-png.js';

// Spy on the core image pipeline functions with pass-through implementations:
// the citty command `run` handlers call these locally, so spying here captures
// the exact padding/quality values the CLI arg parsing produced.
vi.mock('../../src/core/image-optimizer.js', async importOriginal => {
  const mod = await importOriginal<typeof import('../../src/core/image-optimizer.js')>();
  return {
    ...mod,
    detectDiffBoundingBox: vi.fn(mod.detectDiffBoundingBox),
    optimizeImageStandalone: vi.fn(mod.optimizeImageStandalone)
  };
});

import { regressionCommand } from '../../src/cli/commands/regression.js';
import { optimizeCommand } from '../../src/cli/commands/optimize.js';
import { detectDiffBoundingBox, optimizeImageStandalone } from '../../src/core/image-optimizer.js';

const detectDiff = vi.mocked(detectDiffBoundingBox);
const optimizeStandalone = vi.mocked(optimizeImageStandalone);

/** Creates a temp dir with a single synthetic diff image and returns its path. */
async function createDiffFixture(baseDir: string, name: string): Promise<string> {
  const dir = path.join(baseDir, name, 'my-test-Desktop-Chrome');
  fs.mkdirSync(dir, { recursive: true });
  const base = await makePng(300, 200, { r: 255, g: 255, b: 255 });
  const red = await makePng(40, 20, { r: 255, g: 0, b: 0 });
  const diff = await sharp(base)
    .composite([{ input: red, left: 50, top: 50 }])
    .png()
    .toBuffer();
  fs.writeFileSync(path.join(dir, 'button-diff.png'), diff);
  return dir;
}

/** Creates a temp dir with a single supported image and returns the dir. */
async function createImageFixture(baseDir: string, name: string): Promise<string> {
  const dir = path.join(baseDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const png = await makePng(640, 400, { r: 50, g: 100, b: 150 });
  fs.writeFileSync(path.join(dir, 'shot.png'), png);
  return dir;
}

describe('CLI numeric arg parsing (--padding / --quality)', () => {
  const baseDir = path.resolve(process.cwd(), './test-cli-arg-parsing');

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (fs.existsSync(baseDir)) fs.rmSync(baseDir, { recursive: true, force: true });
  });

  describe('--padding (regression)', () => {
    it('passes an explicit 0 through to detectDiffBoundingBox instead of the 32 default', async () => {
      const inputDir = await createDiffFixture(baseDir, 'padding-zero');
      await regressionCommand.run!({
        args: { input: inputDir, output: inputDir, provider: 'openai', lowTokenMode: false, padding: '0', json: false }
      } as never);

      expect(detectDiff).toHaveBeenCalledTimes(1);
      const [, padding] = detectDiff.mock.calls[0]!;
      expect(padding).toBe(0);
    });

    it('keeps a legitimate non-default value (16) as 16', async () => {
      const inputDir = await createDiffFixture(baseDir, 'padding-sixteen');
      await regressionCommand.run!({
        args: { input: inputDir, output: inputDir, provider: 'openai', lowTokenMode: false, padding: '16', json: false }
      } as never);

      const [, padding] = detectDiff.mock.calls[0]!;
      expect(padding).toBe(16);
    });

    it('falls back to 32 when the flag is unparsable garbage', async () => {
      const inputDir = await createDiffFixture(baseDir, 'padding-garbage');
      await regressionCommand.run!({
        args: {
          input: inputDir,
          output: inputDir,
          provider: 'openai',
          lowTokenMode: false,
          padding: 'abc',
          json: false
        }
      } as never);

      const [, padding] = detectDiff.mock.calls[0]!;
      expect(padding).toBe(32);
    });
  });

  describe('--quality (optimize)', () => {
    it.each(['0', '150', '-5', 'abc'])(
      'rejects out-of-range or non-numeric --quality %j with a clean [ZeroVisual] error',
      async quality => {
        const inputDir = await createImageFixture(baseDir, `quality-${quality}`);
        await expect(
          optimizeCommand.run!({
            args: {
              input: inputDir,
              output: undefined,
              provider: 'anthropic',
              lowTokenMode: false,
              quality,
              json: false
            }
          } as never)
        ).rejects.toThrow('[ZeroVisual] --quality must be an integer between 1 and 100');
        // The guard must reject before touching the image pipeline.
        expect(optimizeStandalone).not.toHaveBeenCalled();
      }
    );

    it('keeps a legitimate non-default value (50) as 50', async () => {
      const inputDir = await createImageFixture(baseDir, 'quality-fifty');
      await optimizeCommand.run!({
        args: {
          input: inputDir,
          output: undefined,
          provider: 'anthropic',
          lowTokenMode: false,
          quality: '50',
          json: false
        }
      } as never);

      const options = optimizeStandalone.mock.calls[0]![1]!;
      expect(options.quality).toBe(50);
    });

    it('rejects unparsable garbage with a clean [ZeroVisual] error', async () => {
      const inputDir = await createImageFixture(baseDir, 'quality-garbage');
      await expect(
        optimizeCommand.run!({
          args: {
            input: inputDir,
            output: undefined,
            provider: 'anthropic',
            lowTokenMode: false,
            quality: 'abc',
            json: false
          }
        } as never)
      ).rejects.toThrow('[ZeroVisual] --quality must be an integer between 1 and 100');
      expect(optimizeStandalone).not.toHaveBeenCalled();
    });
  });
});
