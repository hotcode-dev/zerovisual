import fs from 'node:fs';
import path from 'node:path';
import { defineCommand } from 'citty';
import { providerArg, lowTokenModeArg, jsonArg } from './shared-args.js';
import { slugify } from '../../core/slug.js';
import {
  TriagePayloadSchema,
  TargetProviderSchema,
  createTriagePayload,
  type TargetProvider,
  type FailureEntry,
  type ViewportArtifact,
  type TriagePayload
} from '../../core/schema.js';
import {
  detectDiffBoundingBox,
  optimizeImageForProvider,
  collectCompanionImages,
  getProviderDimensions
} from '../../core/image-optimizer.js';

export interface RegressionOptions {
  inputDir?: string;
  outputDir?: string;
  provider?: TargetProvider;
  lowTokenMode?: boolean;
  padding?: number;
  json?: boolean;
}

/**
 * Recursively discovers all Playwright diff image files in a directory
 * (any file whose name ends in `diff.png`, e.g. `test-name-diff.png` or a bare `diff.png`).
 */
function findDiffFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findDiffFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('diff.png')) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Infers viewport project name from directory structure or filename.
 */
function inferProjectName(filePath: string): string {
  const parts = filePath.split(path.sep);
  const dirName = parts[parts.length - 2] ?? '';
  if (/mobile/i.test(dirName)) return 'Mobile Safari';
  if (/desktop/i.test(dirName)) return 'Desktop Chrome';
  if (/tablet/i.test(dirName)) return 'Tablet iPad';
  if (/firefox/i.test(dirName)) return 'Desktop Firefox';
  if (/webkit/i.test(dirName)) return 'Desktop WebKit';
  return dirName || 'Default Viewport';
}

/**
 * Infers test title or testId from file path or directory.
 */
function inferTestId(filePath: string): { testId: string; testTitle: string } {
  const parts = filePath.split(path.sep);
  const dirName = parts[parts.length - 2] ?? 'test-failure';
  // Strip common project suffixes like -Desktop-Chrome, -Mobile-Safari, etc.
  const cleaned = dirName
    .replace(/-(?:Desktop|Mobile|Tablet)[a-zA-Z0-9_-]*/gi, '')
    .replace(/-(?:chromium|firefox|webkit)/gi, '');

  const testId = slugify(cleaned) || 'visual-test';

  const testTitle = cleaned
    .split(/[-_]+/)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

  return { testId, testTitle };
}

/**
 * Returns true when `p` is an existing directory. Used to disambiguate a `.json`
 * output path (the exact payload file) from a legacy directory of the same name.
 */
function isExistingDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Programmatic execution function for the visual regression pre-processor.
 */
export async function runRegressionCommand(options: RegressionOptions = {}): Promise<TriagePayload> {
  const inputDir = path.resolve(process.cwd(), options.inputDir ?? './test-results');
  if (!fs.existsSync(inputDir)) {
    throw new Error(`[ZeroVisual] --input path does not exist: ${inputDir}`);
  }
  const resolvedOutput = path.resolve(process.cwd(), options.outputDir ?? inputDir);

  // Dual --output contract (mirrors optimize.ts): a path ending in `.json` that is
  // not an existing directory is the exact payload file — parent dirs are created as
  // needed and WebP artifacts land in `<dirname>/artifacts/`. Anything else (a plain
  // directory, the default, or an existing `*.json` directory) keeps directory
  // semantics: payload at `<dir>/triage-ready.json`, artifacts at `<dir>/artifacts/`.
  const isFilePathMode =
    options.outputDir !== undefined && resolvedOutput.endsWith('.json') && !isExistingDirectory(resolvedOutput);

  const outputDir = isFilePathMode ? path.dirname(resolvedOutput) : resolvedOutput;
  const outputFile = isFilePathMode ? resolvedOutput : path.join(resolvedOutput, 'triage-ready.json');
  const provider = options.provider ?? 'openai';
  const lowTokenMode = options.lowTokenMode ?? false;
  const padding = options.padding ?? 32;

  const diffFiles = findDiffFiles(inputDir);

  if (diffFiles.length === 0) {
    const emptyPayload = createTriagePayload('regression', provider, getProviderDimensions(provider, lowTokenMode), []);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            mode: 'regression',
            totalFailures: 0,
            targetProvider: provider,
            tileDimensions: emptyPayload.tileDimensions,
            failures: []
          },
          null,
          2
        )
      );
    } else {
      console.log(`[ZeroVisual] No visual diff files (*-diff.png) found in ${inputDir}. Zero tokens consumed.`);
    }
    return emptyPayload;
  }

  const artifactsDir = path.join(outputDir, 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });
  const failureMap = new Map<string, FailureEntry>();

  for (const diffPath of diffFiles) {
    const diffBuffer = fs.readFileSync(diffPath);
    const diffDetection = await detectDiffBoundingBox(diffBuffer, padding);

    const optimizedDiff = await optimizeImageForProvider(diffBuffer, {
      provider,
      lowTokenMode,
      cropBox: diffDetection.boundingBox
    });

    const { testId, testTitle } = inferTestId(diffPath);
    const projectName = inferProjectName(diffPath);
    const safeProject = slugify(projectName);

    const diffImagePath = path.join(artifactsDir, `${testId}-${safeProject}-diff.webp`);
    fs.writeFileSync(diffImagePath, optimizedDiff.buffer);

    // Check for companion -actual.png and -expected.png
    const dir = path.dirname(diffPath);
    const baseName = path
      .basename(diffPath)
      .replace(/-diff\.png$/, '')
      .replace(/diff\.png$/, '');

    const companionImages = await collectCompanionImages(
      suffix => {
        const companionPath = path.join(dir, `${baseName}-${suffix}.png`);
        return fs.existsSync(companionPath) ? fs.readFileSync(companionPath) : null;
      },
      `${testId}-${safeProject}`,
      { artifactsDir, provider, lowTokenMode, cropBox: diffDetection.boundingBox }
    );
    const actualBase64 = companionImages.actual?.base64;
    const actualImagePath = companionImages.actual?.path;
    const expectedBase64 = companionImages.expected?.base64;
    const expectedImagePath = companionImages.expected?.path;

    const viewportArtifact: ViewportArtifact = {
      project: projectName,
      viewport: {
        width: optimizedDiff.width,
        height: optimizedDiff.height
      },
      diffPixelRatio: diffDetection.diffPixelRatio,
      boundingBox: diffDetection.boundingBox,
      ariaSnapshot: `- region "${testTitle}"`,
      computedStyles: {
        display: 'block'
      },
      images: {
        diffBase64: optimizedDiff.dataUri,
        actualBase64,
        expectedBase64,
        diffImagePath,
        actualImagePath,
        expectedImagePath
      }
    };

    const existing = failureMap.get(testId);
    if (existing) {
      existing.viewports.push(viewportArtifact);
    } else {
      failureMap.set(testId, {
        testId,
        testTitle,
        filePath: diffPath,
        selector: 'body',
        viewports: [viewportArtifact]
      });
    }
  }

  const payload = createTriagePayload(
    'regression',
    provider,
    getProviderDimensions(provider, lowTokenMode),
    Array.from(failureMap.values())
  );

  const validated = TriagePayloadSchema.parse(payload);
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(outputFile, JSON.stringify(validated, null, 2), 'utf-8');

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          mode: validated.mode,
          totalFailures: validated.failures.length,
          outputFile,
          targetProvider: validated.targetProvider,
          tileDimensions: validated.tileDimensions,
          failures: validated.failures.map(f => ({
            testId: f.testId,
            testTitle: f.testTitle,
            filePath: f.filePath,
            selector: f.selector,
            viewports: f.viewports.map(v => ({
              project: v.project,
              viewport: v.viewport,
              diffPixelRatio: v.diffPixelRatio,
              boundingBox: v.boundingBox,
              ariaSnapshot: v.ariaSnapshot,
              computedStyles: v.computedStyles,
              diffImagePath: v.images.diffImagePath,
              actualImagePath: v.images.actualImagePath,
              expectedImagePath: v.images.expectedImagePath
            }))
          }))
        },
        null,
        2
      )
    );
  } else {
    console.log(
      `[ZeroVisual] Successfully processed ${diffFiles.length} diff(s) across ${failureMap.size} test(s). Wrote: ${outputFile}`
    );
  }

  return validated;
}

export const regressionCommand = defineCommand({
  meta: {
    name: 'regression',
    description: 'Pre-process Playwright visual regression diffs into token-optimized triage payloads'
  },
  args: {
    input: {
      type: 'string',
      alias: 'i',
      default: './test-results',
      description: 'Path to directory containing Playwright test result attachments'
    },
    output: {
      type: 'string',
      alias: 'o',
      default: './test-results',
      description: 'Output file path (ending in .json) or directory for the triage-ready.json payload'
    },
    provider: providerArg('openai'),
    lowTokenMode: lowTokenModeArg,
    padding: {
      type: 'string',
      default: '32',
      description: 'Bounding box padding in pixels around detected diff region'
    },
    json: jsonArg('Output concise JSON triage summary (with WebP file paths) to stdout')
  },
  async run({ args }) {
    const provider = TargetProviderSchema.parse(args.provider);
    const padding = parseInt(args.padding, 10);
    await runRegressionCommand({
      inputDir: args.input,
      outputDir: args.output,
      provider,
      lowTokenMode: args.lowTokenMode,
      padding: Number.isNaN(padding) ? 32 : padding,
      json: args.json
    });
  }
});
