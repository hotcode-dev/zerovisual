import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { TargetProvider, TileDimensions, BoundingBox } from './schema.js';
import { estimateVisionTokens, getProviderDimensions, percentSavings } from './provider-math.js';

export interface DiffDetectionResult {
  boundingBox: BoundingBox;
  diffPixelCount: number;
  totalPixels: number;
  diffPixelRatio: number;
}

export interface DetectDiffOptions {
  padding?: number;
  diffPixelMatcher?: (r: number, g: number, b: number, a: number) => boolean;
}

export interface OptimizeImageOptions {
  provider?: TargetProvider;
  lowTokenMode?: boolean;
  customDimensions?: TileDimensions;
  cropBox?: BoundingBox;
  /** WebP compression quality (1-100); out-of-range or non-integer values are clamped to the nearest valid value. */
  quality?: number;
}

export interface OptimizedImageResult {
  dataUri: string;
  buffer: Buffer;
  width: number;
  height: number;
  format: 'webp';
  provider: TargetProvider;
  tileDimensions: TileDimensions;
}

/**
 * Provider tile/patch math (PROVIDER_SPECS, getProviderDimensions,
 * estimateVisionTokens) lives in the dependency-free module
 * ./provider-math.ts so the docs-site calculator can reuse it directly in
 * the browser. Re-exported here so the package's public API is unchanged.
 */
export {
  DEFAULT_TARGET_PROVIDER,
  PROVIDER_SPECS,
  estimateVisionTokens,
  fitToTile,
  getProviderDimensions,
  percentSavings
} from './provider-math.js';

/**
 * Default pixel matcher for Playwright / pixelmatch diff images.
 * Detects red diff markers, magenta/rose markers, and high-saturation difference pixels.
 */
export function defaultDiffPixelMatcher(r: number, g: number, b: number, a: number): boolean {
  if (a === 0) return false;
  // Standard red diff (e.g. pixelmatch red or #f43f5e)
  const isRedDiff = r >= 190 && g <= 100 && b <= 120;
  // Standard magenta / pink / rose diff (e.g. Playwright magenta #ff00ff, #ff007f, #e11d48)
  const isMagentaDiff = r >= 190 && g <= 100 && b >= 100;
  // General high-saturation red-dominant diff
  const isHighSatRed = r >= 180 && r - g >= 80 && r - b >= 60;
  return isRedDiff || isMagentaDiff || isHighSatRed;
}

/**
 * Scans a diff image buffer using sharp raw pixel channels,
 * detecting the bounding box of differing pixels and applying clamped padding.
 */
export async function detectDiffBoundingBox(
  imageInput: Buffer | string,
  options: DetectDiffOptions | number = {}
): Promise<DiffDetectionResult> {
  const opts: DetectDiffOptions = typeof options === 'number' ? { padding: options } : options;
  const padding = opts.padding ?? 32;
  const matcher = opts.diffPixelMatcher ?? defaultDiffPixelMatcher;

  const image = sharp(imageInput);
  const metadata = await image.metadata();

  const imgWidth = metadata.width ?? 0;
  const imgHeight = metadata.height ?? 0;

  if (imgWidth === 0 || imgHeight === 0) {
    return {
      boundingBox: { x: 0, y: 0, width: 1, height: 1 },
      diffPixelCount: 0,
      totalPixels: 0,
      diffPixelRatio: 0
    };
  }

  // Ensure raw RGBA channel extraction
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  const channels = info.channels;
  let minX = imgWidth;
  let minY = imgHeight;
  let maxX = -1;
  let maxY = -1;
  let diffPixelCount = 0;
  const totalPixels = imgWidth * imgHeight;

  for (let y = 0; y < imgHeight; y++) {
    const rowOffset = y * imgWidth * channels;
    for (let x = 0; x < imgWidth; x++) {
      const idx = rowOffset + x * channels;
      const r = data[idx]!;
      const g = data[idx + 1]!;
      const b = data[idx + 2]!;
      const a = data[idx + 3]!;

      if (matcher(r, g, b, a)) {
        diffPixelCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // If no diff pixels were identified by matcher, check if there's any non-grayscale variation
  // or fallback to full image
  if (diffPixelCount === 0) {
    return {
      boundingBox: { x: 0, y: 0, width: imgWidth, height: imgHeight },
      diffPixelCount: 0,
      totalPixels,
      diffPixelRatio: 0
    };
  }

  const clampedX = Math.max(0, minX - padding);
  const clampedY = Math.max(0, minY - padding);
  const clampedWidth = Math.min(imgWidth, maxX + padding + 1) - clampedX;
  const clampedHeight = Math.min(imgHeight, maxY + padding + 1) - clampedY;

  return {
    boundingBox: {
      x: Math.round(clampedX),
      y: Math.round(clampedY),
      width: Math.max(1, Math.round(clampedWidth)),
      height: Math.max(1, Math.round(clampedHeight))
    },
    diffPixelCount,
    totalPixels,
    diffPixelRatio: Math.min(1, Number((diffPixelCount / totalPixels).toFixed(6)))
  };
}

/**
 * Crops (if cropBox provided), downscales with model-tile math,
 * and encodes to WebP Base64 data URI.
 */
export async function optimizeImageForProvider(
  imageInput: Buffer | string,
  options: OptimizeImageOptions = {}
): Promise<OptimizedImageResult> {
  const provider = options.provider ?? 'openai';
  const tileDims = getProviderDimensions(provider, options.lowTokenMode, options.customDimensions);
  // sharp.webp() throws unless quality is an integer in 1..100, so clamp any
  // out-of-range / non-integer / non-finite input instead of letting raw
  // sharp errors escape.
  const rawQuality = options.quality;
  const quality =
    typeof rawQuality === 'number' && Number.isFinite(rawQuality)
      ? Math.min(100, Math.max(1, Math.round(rawQuality)))
      : 80;

  let pipeline = sharp(imageInput);
  const metadata = await pipeline.metadata();
  const origWidth = metadata.width ?? 1;
  const origHeight = metadata.height ?? 1;

  if (options.cropBox) {
    const box = options.cropBox;
    // Clamp crop region strictly inside source image boundaries
    const left = Math.max(0, Math.min(box.x, origWidth - 1));
    const top = Math.max(0, Math.min(box.y, origHeight - 1));
    const width = Math.max(1, Math.min(box.width, origWidth - left));
    const height = Math.max(1, Math.min(box.height, origHeight - top));

    pipeline = pipeline.extract({ left, top, width, height });
  }

  pipeline = pipeline.resize({
    width: tileDims.maxWidth,
    height: tileDims.maxHeight,
    fit: 'inside',
    withoutEnlargement: true
  });

  pipeline = pipeline.webp({ quality });

  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  const dataUri = `data:image/webp;base64,${data.toString('base64')}`;

  return {
    dataUri,
    buffer: data,
    width: info.width,
    height: info.height,
    format: 'webp',
    provider,
    tileDimensions: tileDims
  };
}

export type CompanionSuffix = 'actual' | 'expected';

export interface CompanionImageOptions extends OptimizeImageOptions {
  artifactsDir: string;
  /** The `${testId}-${safeProject}` prefix used to name the artifact. */
  baseName: string;
  suffix: CompanionSuffix;
}

export type CompanionImageCollection = Partial<Record<CompanionSuffix, { base64: string; path: string }>>;

/**
 * Shared companion-image (actual/expected) pipeline: optimizes the source
 * buffer and writes the WebP artifact to `${baseName}-${suffix}.webp`
 * under `artifactsDir`.
 */
export async function optimizeAndWriteCompanionImage(
  source: Buffer,
  opts: CompanionImageOptions
): Promise<{ dataUri: string; imagePath: string }> {
  const optimized = await optimizeImageForProvider(source, opts);
  const imagePath = path.join(opts.artifactsDir, `${opts.baseName}-${opts.suffix}.webp`);
  fs.writeFileSync(imagePath, optimized.buffer);
  return { dataUri: optimized.dataUri, imagePath };
}

/**
 * Shared companion-image collection loop: resolves each actual/expected source
 * buffer via `readBuffer` (returning `null` to skip a suffix) and runs it
 * through `optimizeAndWriteCompanionImage` under `artifactsDir`.
 */
export async function collectCompanionImages(
  readBuffer: (suffix: CompanionSuffix) => Buffer | null | undefined,
  baseName: string,
  opts: Omit<CompanionImageOptions, 'baseName' | 'suffix'>
): Promise<CompanionImageCollection> {
  const out: CompanionImageCollection = {};
  for (const suffix of ['actual', 'expected'] as const) {
    const buf = readBuffer(suffix);
    if (!buf) continue;
    const companion = await optimizeAndWriteCompanionImage(buf, { ...opts, baseName, suffix });
    out[suffix] = { base64: companion.dataUri, path: companion.imagePath };
  }
  return out;
}

export interface ImageOptimizationStats {
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  originalTokens: number;
  optimizedWidth: number;
  optimizedHeight: number;
  optimizedBytes: number;
  optimizedTokens: number;
  tokenSavingsPercent: number;
  byteSavingsPercent: number;
}

/**
 * Standalone optimizer for arbitrary screenshots or UI images,
 * returning the optimized WebP buffer alongside token and byte efficiency stats.
 *
 * When `options.provider` is omitted it defaults to `'openai'`, matching
 * `optimizeImageForProvider` / `getProviderDimensions`. The resolved provider and
 * `lowTokenMode` are passed through to the resize pipeline and reused for the token
 * stats, so `stats.originalTokens` / `stats.optimizedTokens` always agree with
 * `result.provider` and `result.tileDimensions`.
 */
export async function optimizeImageStandalone(
  imageInput: Buffer | string,
  options: OptimizeImageOptions = {}
): Promise<{
  result: OptimizedImageResult;
  stats: ImageOptimizationStats;
}> {
  const provider = options.provider ?? 'openai';
  const lowTokenMode = options.lowTokenMode ?? false;

  const metadata = await sharp(imageInput).metadata();
  const origWidth = metadata.width ?? 1;
  const origHeight = metadata.height ?? 1;
  const origBytes = metadata.size ?? (Buffer.isBuffer(imageInput) ? imageInput.length : 0);

  const result = await optimizeImageForProvider(imageInput, { ...options, provider, lowTokenMode });

  const origTokens = estimateVisionTokens(origWidth, origHeight, provider, lowTokenMode);
  const optTokens = estimateVisionTokens(result.width, result.height, provider, lowTokenMode);

  const tokenSavingsPercent = percentSavings(origTokens, optTokens);
  const byteSavingsPercent = percentSavings(origBytes, result.buffer.length);

  return {
    result,
    stats: {
      originalWidth: origWidth,
      originalHeight: origHeight,
      originalBytes: origBytes,
      originalTokens: origTokens,
      optimizedWidth: result.width,
      optimizedHeight: result.height,
      optimizedBytes: result.buffer.length,
      optimizedTokens: optTokens,
      tokenSavingsPercent,
      byteSavingsPercent
    }
  };
}
