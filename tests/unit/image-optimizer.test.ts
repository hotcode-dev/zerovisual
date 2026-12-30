import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { makePng } from '../helpers/make-png.js';
import { makeTmpDir, cleanupTmpDirs } from '../helpers/tmp-dir.js';
import {
  defaultDiffPixelMatcher,
  detectDiffBoundingBox,
  optimizeImageForProvider,
  optimizeAndWriteCompanionImage,
  collectCompanionImages
} from '../../src/core/image-optimizer.js';
import { readRepoFile } from '../helpers/read-repo-file.js';

describe('Model-Aware Image Optimizer', () => {
  describe('defaultDiffPixelMatcher', () => {
    // Pre-refactor 3-clause implementation, kept as the behavioral oracle
    // for the exhaustive equivalence check below.
    const legacyMatcher = (r: number, g: number, b: number, a: number): boolean => {
      if (a === 0) return false;
      const isRedDiff = r >= 190 && g <= 100 && b <= 120;
      const isMagentaDiff = r >= 190 && g <= 100 && b >= 100;
      const isHighSatRed = r >= 180 && r - g >= 80 && r - b >= 60;
      return isRedDiff || isMagentaDiff || isHighSatRed;
    };

    it('is exhaustively equivalent to the pre-refactor 3-clause matcher', () => {
      let mismatches = 0;
      for (let r = 0; r < 256; r++) {
        for (let g = 0; g < 256; g++) {
          for (let b = 0; b < 256; b++) {
            if (defaultDiffPixelMatcher(r, g, b, 255) !== legacyMatcher(r, g, b, 255)) {
              mismatches++;
            }
          }
        }
      }
      expect(mismatches).toBe(0);
    });

    it('matches red and magenta markers regardless of the blue channel', () => {
      // Pure red and pure magenta both hit r >= 190 && g <= 100.
      expect(defaultDiffPixelMatcher(255, 0, 0, 255)).toBe(true);
      expect(defaultDiffPixelMatcher(255, 0, 255, 255)).toBe(true);
      // b is irrelevant to the r,g match — every b in 0..255 must agree,
      // including the values the old split's comments claimed to separate.
      for (const b of [0, 100, 120, 121, 255]) {
        expect(defaultDiffPixelMatcher(190, 100, b, 255)).toBe(true);
      }
    });

    it('rejects low-saturation and below-threshold pixels', () => {
      expect(defaultDiffPixelMatcher(100, 0, 0, 255)).toBe(false); // r < 180
      expect(defaultDiffPixelMatcher(200, 140, 0, 255)).toBe(false); // g > 100, r - g < 80
      expect(defaultDiffPixelMatcher(189, 101, 140, 255)).toBe(false); // r < 190, r - b < 60
    });

    it('short-circuits on fully transparent pixels', () => {
      expect(defaultDiffPixelMatcher(255, 0, 0, 0)).toBe(false);
    });

    it('source no longer carries the tautological b-split clauses', () => {
      const src = readRepoFile('src/core/image-optimizer.ts');
      expect(src).not.toContain('isMagentaDiff');
      expect(src).not.toContain('b <= 120');
    });
  });

  describe('detectDiffBoundingBox', () => {
    it('should detect minimal bounding box with 32px padding on synthetic 1920x1080 diff', async () => {
      // Create white 1920x1080 canvas
      const base = await makePng(1920, 1080, { r: 255, g: 255, b: 255 });

      // Create a red diff patch at (200, 300) with size 100x50
      const redPatch = await makePng(100, 50, { r: 255, g: 0, b: 0 });

      const diffImage = await sharp(base)
        .composite([{ input: redPatch, left: 200, top: 300 }])
        .png()
        .toBuffer();

      const result = await detectDiffBoundingBox(diffImage, 32);

      // (200 - 32) = 168, (300 - 32) = 268
      // width = 100 + 64 = 164, height = 50 + 64 = 114
      expect(result.boundingBox.x).toBe(168);
      expect(result.boundingBox.y).toBe(268);
      expect(result.boundingBox.width).toBe(164);
      expect(result.boundingBox.height).toBe(114);
      expect(result.diffPixelCount).toBe(100 * 50);
      expect(result.diffPixelRatio).toBeGreaterThan(0);
    });

    it('detects a pure-magenta diff patch via the default matcher', async () => {
      // #ff00ff only satisfies r >= 190 && g <= 100 — the collapsed clause
      // must still catch it end-to-end (the old isRedDiff b <= 120 alone
      // would have missed it).
      const base = await makePng(200, 200, { r: 255, g: 255, b: 255 });
      const magentaPatch = await makePng(40, 30, { r: 255, g: 0, b: 255 });

      const diffImage = await sharp(base)
        .composite([{ input: magentaPatch, left: 50, top: 60 }])
        .png()
        .toBuffer();

      const result = await detectDiffBoundingBox(diffImage, 0);

      expect(result.boundingBox).toEqual({ x: 50, y: 60, width: 40, height: 30 });
      expect(result.diffPixelCount).toBe(40 * 30);
    });

    it('should clamp bounding box to boundaries when diff is near edges', async () => {
      const base = await makePng(500, 500, { r: 255, g: 255, b: 255 });

      const redPatch = await makePng(20, 20, { r: 255, g: 0, b: 0 });

      // Put diff at (5, 5)
      const diffImage = await sharp(base)
        .composite([{ input: redPatch, left: 5, top: 5 }])
        .png()
        .toBuffer();

      const result = await detectDiffBoundingBox(diffImage, 32);

      expect(result.boundingBox.x).toBe(0);
      expect(result.boundingBox.y).toBe(0);
      expect(result.boundingBox.width).toBe(57); // 5 + 20 + 32 = 57
      expect(result.boundingBox.height).toBe(57);
    });

    it('should fallback to full image if no diff pixels found', async () => {
      const base = await makePng(400, 300, { r: 255, g: 255, b: 255 });

      const result = await detectDiffBoundingBox(base, 32);

      expect(result.boundingBox).toEqual({ x: 0, y: 0, width: 400, height: 300 });
      expect(result.diffPixelCount).toBe(0);
      expect(result.diffPixelRatio).toBe(0);
    });
  });

  describe('optimizeImageForProvider', () => {
    it('should downscale 1920x1080 desktop screenshot to fit openai 512x512 grid without exceeding bounds', async () => {
      const imageBuffer = await makePng(1920, 1080, { r: 100, g: 150, b: 200 });

      const result = await optimizeImageForProvider(imageBuffer, { provider: 'openai' });

      expect(result.format).toBe('webp');
      expect(result.dataUri).toMatch(/^data:image\/webp;base64,/);
      expect(result.width).toBe(512);
      expect(result.height).toBe(288); // 1080 * (512 / 1920) = 288
      expect(result.width).toBeLessThanOrEqual(512);
      expect(result.height).toBeLessThanOrEqual(512);
    });

    it('should fit anthropic 504x504 grid on 375x812 mobile viewport', async () => {
      const imageBuffer = await makePng(375, 812, { r: 50, g: 50, b: 50 });

      const result = await optimizeImageForProvider(imageBuffer, { provider: 'anthropic' });

      expect(result.height).toBe(504);
      expect(result.width).toBe(233); // 375 * (504 / 812) = 232.75 -> 233
      expect(result.width).toBeLessThanOrEqual(504);
      expect(result.height).toBeLessThanOrEqual(504);
    });

    it('should honor gemini lowTokenMode 384x384', async () => {
      const imageBuffer = await makePng(1200, 1200, { r: 10, g: 20, b: 30 });

      const result = await optimizeImageForProvider(imageBuffer, {
        provider: 'gemini',
        lowTokenMode: true
      });

      expect(result.width).toBe(384);
      expect(result.height).toBe(384);
    });

    it('should honor withoutEnlargement: true when crop region is smaller than grid', async () => {
      const imageBuffer = await makePng(800, 600, { r: 200, g: 200, b: 200 });

      // Crop box is 200x150, smaller than 512x512
      const result = await optimizeImageForProvider(imageBuffer, {
        provider: 'openai',
        cropBox: { x: 50, y: 50, width: 200, height: 150 }
      });

      expect(result.width).toBe(200);
      expect(result.height).toBe(150);
    });
  });

  describe('quality clamping (sharp requires an integer quality in 1..100)', () => {
    it('clamps high out-of-range quality to 100 instead of throwing a sharp exception', async () => {
      const buffer = await makePng(120, 80, { r: 10, g: 10, b: 10 });

      // Before the guard this rejected with "Expected integer between 1 and 100
      // for quality but received 150 of type number".
      const clamped = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 150 });
      const upperBound = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 100 });

      expect(clamped.format).toBe('webp');
      expect(clamped.buffer.length).toBeGreaterThan(0);
      // Clamping to the exact boundary must be byte-identical to passing 100.
      expect(clamped.buffer).toEqual(upperBound.buffer);
    });

    it('clamps low out-of-range quality (0 and negative) to 1', async () => {
      const buffer = await makePng(120, 80, { r: 10, g: 10, b: 10 });

      const zero = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 0 });
      const negative = await optimizeImageForProvider(buffer, { provider: 'openai', quality: -5 });
      const lowerBound = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 1 });

      expect(zero.buffer).toEqual(lowerBound.buffer);
      expect(negative.buffer).toEqual(lowerBound.buffer);
    });

    it('rounds non-integer quality to the nearest integer instead of throwing', async () => {
      const buffer = await makePng(120, 80, { r: 10, g: 10, b: 10 });

      const fractional = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 75.6 });
      const rounded = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 76 });

      expect(fractional.buffer).toEqual(rounded.buffer);
    });

    it('falls back to the default quality 80 when quality is missing or non-finite', async () => {
      const buffer = await makePng(120, 80, { r: 10, g: 10, b: 10 });

      const missing = await optimizeImageForProvider(buffer, { provider: 'openai' });
      const nan = await optimizeImageForProvider(buffer, { provider: 'openai', quality: Number.NaN });
      const defaultQuality = await optimizeImageForProvider(buffer, { provider: 'openai', quality: 80 });

      expect(missing.buffer).toEqual(defaultQuality.buffer);
      expect(nan.buffer).toEqual(defaultQuality.buffer);
    });
  });

  describe('optimizeAndWriteCompanionImage', () => {
    let artifactsDir: string;

    beforeEach(() => {
      artifactsDir = makeTmpDir('zv-companion-');
    });

    afterEach(cleanupTmpDirs);

    it('should write `${baseName}-actual.webp` to artifactsDir and return its dataUri', async () => {
      const imageBuffer = await makePng(800, 600, { r: 20, g: 40, b: 60 });

      const result = await optimizeAndWriteCompanionImage(imageBuffer, {
        artifactsDir,
        baseName: 'test1-myproject',
        suffix: 'actual',
        provider: 'openai'
      });

      const expectedPath = path.join(artifactsDir, 'test1-myproject-actual.webp');
      expect(result.imagePath).toBe(expectedPath);
      expect(result.dataUri).toMatch(/^data:image\/webp;base64,/);
      expect(fs.existsSync(expectedPath)).toBe(true);

      const onDisk = fs.readFileSync(expectedPath);
      expect(onDisk.length).toBeGreaterThan(0);
      expect(result.dataUri).toBe(`data:image/webp;base64,${onDisk.toString('base64')}`);
    });

    it('should name the expected-suffix artifact `${baseName}-expected.webp`', async () => {
      const imageBuffer = await makePng(300, 300, { r: 1, g: 2, b: 3 });

      const result = await optimizeAndWriteCompanionImage(imageBuffer, {
        artifactsDir,
        baseName: 'test2-myproject',
        suffix: 'expected',
        provider: 'anthropic'
      });

      const expectedPath = path.join(artifactsDir, 'test2-myproject-expected.webp');
      expect(result.imagePath).toBe(expectedPath);
      expect(fs.existsSync(expectedPath)).toBe(true);
      expect(result.dataUri).toMatch(/^data:image\/webp;base64,/);
    });

    it('should apply cropBox when passed through the helper', async () => {
      const imageBuffer = await makePng(800, 600, { r: 100, g: 100, b: 100 });

      await optimizeAndWriteCompanionImage(imageBuffer, {
        artifactsDir,
        baseName: 'test3-myproject',
        suffix: 'actual',
        provider: 'openai',
        cropBox: { x: 10, y: 20, width: 200, height: 150 }
      });

      const meta = await sharp(path.join(artifactsDir, 'test3-myproject-actual.webp')).metadata();
      expect(meta.width).toBe(200);
      expect(meta.height).toBe(150);
    });
  });

  describe('collectCompanionImages', () => {
    let artifactsDir: string;

    beforeEach(() => {
      artifactsDir = makeTmpDir('zv-collect-');
    });

    afterEach(cleanupTmpDirs);

    it('should collect both actual and expected when both buffers resolve', async () => {
      const actualBuf = await makePng(800, 600, { r: 200, g: 10, b: 10 });
      const expectedBuf = await makePng(800, 600, { r: 10, g: 200, b: 10 });

      const result = await collectCompanionImages(
        suffix => (suffix === 'actual' ? actualBuf : expectedBuf),
        'test1-myproject',
        { artifactsDir, provider: 'openai' }
      );

      expect(Object.keys(result).sort()).toEqual(['actual', 'expected']);

      const actualPath = path.join(artifactsDir, 'test1-myproject-actual.webp');
      const expectedPath = path.join(artifactsDir, 'test1-myproject-expected.webp');
      expect(result.actual?.path).toBe(actualPath);
      expect(result.expected?.path).toBe(expectedPath);
      expect(fs.existsSync(actualPath)).toBe(true);
      expect(fs.existsSync(expectedPath)).toBe(true);

      // dataUri must round-trip to the bytes written on disk
      expect(result.actual?.base64).toBe(`data:image/webp;base64,${fs.readFileSync(actualPath).toString('base64')}`);
      expect(result.expected?.base64).toBe(
        `data:image/webp;base64,${fs.readFileSync(expectedPath).toString('base64')}`
      );
    });

    it('should emit distinct base64 payloads for distinct source images', async () => {
      const actualBuf = await makePng(400, 400, { r: 255, g: 0, b: 0 });
      const expectedBuf = await makePng(400, 400, { r: 0, g: 255, b: 0 });

      const result = await collectCompanionImages(
        suffix => (suffix === 'actual' ? actualBuf : expectedBuf),
        'test2-myproject',
        { artifactsDir, provider: 'openai' }
      );

      expect(result.actual?.base64).toBeDefined();
      expect(result.expected?.base64).toBeDefined();
      expect(result.actual?.base64).not.toBe(result.expected?.base64);
    });

    it('should skip a suffix whose reader returns null and omit its key', async () => {
      const actualBuf = await makePng(300, 300, { r: 5, g: 5, b: 5 });

      const result = await collectCompanionImages(
        suffix => (suffix === 'actual' ? actualBuf : null),
        'test3-myproject',
        { artifactsDir, provider: 'openai' }
      );

      expect(result.actual?.path).toBe(path.join(artifactsDir, 'test3-myproject-actual.webp'));
      expect(fs.existsSync(path.join(artifactsDir, 'test3-myproject-actual.webp'))).toBe(true);
      // expected must be absent (no key), not undefined-valued
      expect(result.expected).toBeUndefined();
      expect(fs.existsSync(path.join(artifactsDir, 'test3-myproject-expected.webp'))).toBe(false);
    });

    it('should skip a suffix whose reader returns undefined as well', async () => {
      const result = await collectCompanionImages(() => undefined, 'test4-myproject', {
        artifactsDir,
        provider: 'openai'
      });

      expect(result).toEqual({});
    });

    it('should return an empty collection when no suffix resolves', async () => {
      const result = await collectCompanionImages(() => null, 'test5-myproject', {
        artifactsDir,
        provider: 'openai'
      });

      expect(result).toEqual({});
      // No artifacts written
      expect(fs.readdirSync(artifactsDir)).toEqual([]);
    });

    it('should pass cropBox and provider through to the underlying optimizer', async () => {
      const actualBuf = await makePng(800, 600, { r: 100, g: 100, b: 100 });
      const expectedBuf = await makePng(800, 600, { r: 100, g: 100, b: 100 });

      const result = await collectCompanionImages(
        suffix => (suffix === 'actual' ? actualBuf : expectedBuf),
        'test6-myproject',
        { artifactsDir, provider: 'openai', cropBox: { x: 10, y: 20, width: 200, height: 150 } }
      );

      // cropBox is honored: the written actual artifact should be the crop size
      const meta = await sharp(result.actual!.path).metadata();
      expect(meta.width).toBe(200);
      expect(meta.height).toBe(150);
      expect(result.expected?.path).toBe(path.join(artifactsDir, 'test6-myproject-expected.webp'));
    });
  });
});
