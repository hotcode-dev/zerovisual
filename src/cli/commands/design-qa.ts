import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { defineCommand } from 'citty';
import { providerArg, lowTokenModeArg, jsonArg } from './shared-args.js';
import { slugify } from '../../core/slug.js';
import type { Browser } from '@playwright/test';
import {
  TriagePayloadSchema,
  TargetProviderSchema,
  createTriagePayload,
  type TargetProvider,
  type TriagePayload,
  type FailureEntry,
  type ViewportArtifact,
  type ViolationCropArtifact,
  type HeuristicViolation,
  type PenpotDelta,
  type DesignMdDelta
} from '../../core/schema.js';
import { optimizeImageForProvider, getProviderDimensions } from '../../core/image-optimizer.js';
import { captureDomContext, auditPageHeuristics } from '../../core/dom-extractor.js';
import { parsePenpotTokens, diffPenpotAgainstDom, type PenpotNodeToken } from '../../core/penpot-parser.js';
import {
  loadDesignMdFromWorkspace,
  loadImpeccableConfig,
  diffDesignMdAgainstDom
} from '../../core/design-md-parser.js';
import { clusterViolationBoundingBoxes } from '../../core/heuristic-linter.js';

export interface DesignQaOptions {
  /**
   * One or more target URLs to audit in a single run. Accepts a single URL, a
   * comma-separated list, or a repeated-flag array (citty collects repeated
   * `--url` flags into `string[]`). Each array entry is ONE atomic target and
   * is never split on commas. Each parsed segment must be a parseable
   * absolute URL — a URL that legitimately contains a comma cannot be expressed
   * via the comma-separated form and must use repeated `--url` flags instead.
   */
  url: string | string[];
  penpotPath?: string;
  designMdPath?: string;
  maxCrops?: number;
  outputDir?: string;
  provider?: TargetProvider;
  lowTokenMode?: boolean;
  json?: boolean;
  browserInstance?: Browser; // Allows passing mock or existing browser in tests
}

export const DEFAULT_DESIGN_VIEWPORTS = [
  { name: 'Desktop', width: 1440, height: 900, isMobile: false },
  { name: 'Mobile', width: 390, height: 844, isMobile: true }
];

/** Per-page audit summary used by the aggregated stdout summary (`pages` in --json). */
interface PageAuditSummary {
  url: string;
  testId: string;
  status: 'ok' | 'failed';
  violationCount: number;
  penpotDeltaCount: number;
  designMdDeltaCount: number;
  error?: string;
}

/**
 * Normalize the raw `--url` input into a deduplicated list of target URLs.
 *
 * A single string may be comma-separated. An array — what citty produces when
 * `--url` is repeated — is a list of ATOMIC targets: each entry is one URL and
 * is never split, so a URL that legitimately contains a comma survives via the
 * repeated-flag escape hatch (review round 1, blocker). In both forms segments
 * are trimmed, deduplicated, and validated as a parseable absolute URL so a
 * comma-containing URL passed via the comma-separated form fails loudly instead
 * of being silently truncated (review round 0, Major #1). Throws when no target
 * survives parsing or any segment is not a parseable URL.
 */
function parseDesignQaTargets(rawUrl: string | string[]): string[] {
  const parts = Array.isArray(rawUrl) ? rawUrl : rawUrl.split(',');
  const segments: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed) segments.push(trimmed);
  }

  const unique = [...new Set(segments)];
  if (unique.length === 0) {
    // The flag was present but parsed to nothing (e.g. `--url ","`): a distinct
    // message from citty's required-arg "missing option" error (review #8).
    throw new Error('Invalid --url: no targets after parsing (use repeated --url or comma-separated values)');
  }
  for (const target of unique) {
    try {
      new URL(target);
    } catch {
      throw new Error(
        `[ZeroVisual] design-qa: invalid --url target (not a parseable absolute URL): ${target}. ` +
          'URLs containing a comma must be passed as repeated --url flags, not comma-separated.'
      );
    }
  }
  return unique;
}

/**
 * Assign a unique `design-qa-<slug>` testId to every target URL, in input order.
 *
 * slugify("http://a.com") and slugify("http://a.com/") collapse to the same slug,
 * so a later target's natural slug can equal an earlier target's suffixed form.
 * To guarantee the no-collision contract universally, each candidate is checked
 * against the whole run's used set and numeric suffixes (-2, -3, ...) are appended
 * until unused (review round 0, Major #2).
 */
function assignUniqueTestIds(targets: string[]): string[] {
  const used = new Set<string>();
  const result: string[] = [];
  for (const target of targets) {
    const base = `design-qa-${slugify(target)}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix++;
    }
    used.add(candidate);
    result.push(candidate);
  }
  return result;
}

export async function runDesignQaCommand(options: DesignQaOptions): Promise<TriagePayload> {
  const { penpotPath, designMdPath } = options;
  const targets = parseDesignQaTargets(options.url);

  // Explicit design-input paths are user intent: fail loudly instead of
  // silently skipping the comparison (mirrors the regression --input contract).
  // Guarded before any side effects (mkdir, browser launch) so the failure
  // path writes no payload and no artifacts.
  if (penpotPath) {
    const resolvedPenpot = path.resolve(process.cwd(), penpotPath);
    if (!fs.existsSync(resolvedPenpot)) {
      throw new Error(`[ZeroVisual] --penpot path does not exist: ${resolvedPenpot}`);
    }
  }
  if (designMdPath) {
    const resolvedDesignMd = path.resolve(process.cwd(), designMdPath);
    if (!fs.existsSync(resolvedDesignMd)) {
      throw new Error(`[ZeroVisual] --designMd path does not exist: ${resolvedDesignMd}`);
    }
  }

  const outputDir = path.resolve(process.cwd(), options.outputDir ?? './test-results');
  const artifactsDir = path.join(outputDir, 'artifacts');
  fs.mkdirSync(artifactsDir, { recursive: true });
  const testIds = assignUniqueTestIds(targets);
  const provider = options.provider ?? 'openai';
  const lowTokenMode = options.lowTokenMode ?? false;
  const maxCrops = options.maxCrops ?? 4;

  // Load Impeccable project config (.impeccable/config.json) and DESIGN.md if present
  const impeccableConfig = loadImpeccableConfig(process.cwd());
  const designMd = impeccableConfig.designSystemEnabled
    ? loadDesignMdFromWorkspace(process.cwd(), designMdPath)
    : undefined;

  // Parse Penpot tokens once (before the per-page loop) so each page can diff
  // against its OWN computed styles instead of a selector-colliding run-level
  // merge (review round 0, Major #3).
  let penpotTokens: PenpotNodeToken[] | undefined;
  if (penpotPath && fs.existsSync(penpotPath)) {
    const content = fs.readFileSync(penpotPath, 'utf-8');
    const isSvg = penpotPath.endsWith('.svg') || content.trim().startsWith('<svg');
    penpotTokens = parsePenpotTokens(content, isSvg ? 'svg' : 'json');
  }

  let browser = options.browserInstance;
  let ownBrowser = false;

  if (!browser) {
    let chromium: (typeof import('@playwright/test'))['chromium'];
    try {
      const pw = await import('@playwright/test');
      chromium = pw.chromium;
    } catch {
      throw new Error(
        '[@playwright/test is required to run design-qa]. Please install it via: npm install --save-dev @playwright/test'
      );
    }
    browser = await chromium.launch({ headless: true });
    ownBrowser = true;
  }

  const failures: FailureEntry[] = [];
  const allViolations: HeuristicViolation[] = [];
  const allPenpotDeltas: PenpotDelta[] = [];
  const allDesignMdDeltas: DesignMdDelta[] = [];
  const allViewports: ViewportArtifact[] = [];
  const pagesSummary: PageAuditSummary[] = [];
  const failedPages: { url: string; error: string }[] = [];

  try {
    for (let i = 0; i < targets.length; i++) {
      const url = targets[i]!;
      const testId = testIds[i]!;
      const pageViolations: HeuristicViolation[] = [];
      const pageViewports: ViewportArtifact[] = [];
      // Per-page computed styles: merged across this page's viewports only, so
      // Penpot/DESIGN.md deltas never compare against another page's styles.
      const pageDomStyles: Record<string, Record<string, string>> = {};
      let pageFailed = false;
      let pageError = '';

      for (const vp of DEFAULT_DESIGN_VIEWPORTS) {
        const page = await browser.newPage({
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile
        });

        try {
          await page.goto(url, { waitUntil: 'load', timeout: 30000 });
        } catch {
          try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
          } catch (e: any) {
            // Always release the failed page before moving on (review round 0,
            // Nit #5): with an injected browserInstance the page would otherwise
            // persist across the remaining targets.
            await page.close();
            if (targets.length === 1) {
              // Single-target backward compatibility: abort loudly, write nothing.
              throw new Error(
                `[ZeroVisual] design-qa: failed to navigate to ${url} (${e?.message ?? e}) — audit aborted`
              );
            }
            // Multi-target: record this page's failure and continue so successful
            // pages still produce payload entries + artifacts (no false green).
            pageFailed = true;
            pageError = String(e?.message ?? e);
            break;
          }
        }

        // Shared options for both the full-page audit and the scoped DOM capture
        const pageOpts = {
          isMobileViewport: vp.isMobile,
          viewportName: vp.name,
          designMd,
          ignoreRules: impeccableConfig.ignoreRules
        };

        // Collect DOM heuristics, rendered AI-slop rules, and computed styles
        const { heuristicViolations, computedStylesMap } = await auditPageHeuristics(page, pageOpts);
        Object.assign(pageDomStyles, computedStylesMap);

        // Scoped DOM context
        const domContext = await captureDomContext(page, 'body', pageOpts);

        // Capture above-the-fold viewport screenshot and downscale to 1-tile WebP
        const rawScreenshot = await page.screenshot({ fullPage: false });
        const optimized = await optimizeImageForProvider(rawScreenshot, {
          provider,
          lowTokenMode
        });

        const safeVpName = slugify(vp.name);
        const diffImagePath = path.join(artifactsDir, `${testId}-${safeVpName}.webp`);
        fs.writeFileSync(diffImagePath, optimized.buffer);

        // Capture full-page buffer to generate clustered 1-tile violation crops (including below-the-fold)
        const violationCrops: ViolationCropArtifact[] = [];
        if (maxCrops > 0 && heuristicViolations.some(v => v.boundingBox)) {
          let fullPageBuffer = rawScreenshot;
          try {
            fullPageBuffer = await page.screenshot({ fullPage: true });
          } catch {
            fullPageBuffer = rawScreenshot;
          }

          const meta = await sharp(fullPageBuffer).metadata();
          const fullW = meta.width ?? vp.width;
          const fullH = meta.height ?? vp.height;

          const clusters = clusterViolationBoundingBoxes(
            heuristicViolations,
            { width: fullW, height: fullH },
            { maxCrops, padding: 32 }
          );

          for (const cluster of clusters) {
            const croppedOpt = await optimizeImageForProvider(fullPageBuffer, {
              provider,
              lowTokenMode,
              cropBox: cluster.boundingBox
            });
            const cropFilePath = path.join(artifactsDir, `${testId}-${safeVpName}-${cluster.id}.webp`);
            fs.writeFileSync(cropFilePath, croppedOpt.buffer);

            for (const vIdx of cluster.violationIndices) {
              if (heuristicViolations[vIdx]) {
                heuristicViolations[vIdx]!.cropImagePath = cropFilePath;
              }
            }

            violationCrops.push({
              id: cluster.id,
              boundingBox: cluster.boundingBox,
              rules: cluster.rules,
              elements: cluster.elements,
              suggestedCommands: cluster.suggestedCommands,
              imagePath: cropFilePath,
              imageBase64: croppedOpt.dataUri
            });
          }
        }

        pageViolations.push(...heuristicViolations);

        pageViewports.push({
          project: vp.name,
          viewport: { width: vp.width, height: vp.height },
          diffPixelRatio: 0,
          boundingBox: {
            x: 0,
            y: 0,
            width: vp.width,
            height: vp.height
          },
          ariaSnapshot: domContext.ariaSnapshot,
          computedStyles: domContext.computedStyles,
          images: {
            diffBase64: optimized.dataUri,
            diffImagePath
          },
          ...(violationCrops.length > 0 ? { violationCrops } : {})
        });

        await page.close();
      }

      if (pageFailed) {
        failedPages.push({ url, error: pageError });
        pagesSummary.push({
          url,
          testId,
          status: 'failed',
          violationCount: 0,
          penpotDeltaCount: 0,
          designMdDeltaCount: 0,
          error: pageError
        });
        continue;
      }

      // Per-page Penpot / DESIGN.md deltas against this page's own styles.
      const pagePenpotDeltas = penpotTokens ? diffPenpotAgainstDom(penpotTokens, pageDomStyles) : [];
      const pageDesignMdDeltas = designMd ? diffDesignMdAgainstDom(designMd, pageDomStyles) : [];

      failures.push({
        testId,
        testTitle: `UI Design QA Audit for ${url}`,
        filePath: url,
        selector: 'body',
        viewports: pageViewports,
        designContext: {
          heuristicViolations: pageViolations,
          penpotDeltas: pagePenpotDeltas,
          ...(pageDesignMdDeltas.length > 0 ? { designMdDeltas: pageDesignMdDeltas } : {})
        }
      });

      allViolations.push(...pageViolations);
      allPenpotDeltas.push(...pagePenpotDeltas);
      allDesignMdDeltas.push(...pageDesignMdDeltas);
      allViewports.push(...pageViewports);
      pagesSummary.push({
        url,
        testId,
        status: 'ok',
        violationCount: pageViolations.length,
        penpotDeltaCount: pagePenpotDeltas.length,
        designMdDeltaCount: pageDesignMdDeltas.length
      });
    }
  } finally {
    if (ownBrowser && browser) {
      await browser.close();
    }
  }

  // Write the payload + artifacts only when at least one page succeeded, so an
  // all-pages-failed run never leaves a misleading empty-failures payload behind.
  const outputFile = path.join(outputDir, 'design-qa-ready.json');
  if (failures.length > 0) {
    const payload = createTriagePayload('design-qa', provider, getProviderDimensions(provider, lowTokenMode), failures);
    const validated = TriagePayloadSchema.parse(payload);
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(outputFile, JSON.stringify(validated, null, 2), 'utf-8');

    const suggestedImpeccableCommands = Array.from(
      new Set(allViolations.map(v => v.suggestedCommand).filter((cmd): cmd is string => Boolean(cmd)))
    );

    // Print the aggregated success summary only when every page succeeded; a run
    // with any failed page loud-fails below instead of emitting a false green.
    if (failedPages.length === 0) {
      if (options.json) {
        if (targets.length === 1) {
          // Single-target --json shape: byte-for-byte backward compatible.
          console.log(
            JSON.stringify(
              {
                status: 'success',
                url: targets[0],
                outputFile,
                targetProvider: provider,
                tileDimensions: validated.tileDimensions,
                heuristicViolationsCount: allViolations.length,
                penpotDeltasCount: allPenpotDeltas.length,
                designMdDeltasCount: allDesignMdDeltas.length,
                suggestedImpeccableCommands,
                heuristicViolations: allViolations,
                penpotDeltas: allPenpotDeltas,
                ...(allDesignMdDeltas.length > 0 ? { designMdDeltas: allDesignMdDeltas } : {}),
                viewports: allViewports.map(v => ({
                  project: v.project,
                  viewport: v.viewport,
                  ariaSnapshot: v.ariaSnapshot,
                  computedStyles: v.computedStyles,
                  diffImagePath: v.images.diffImagePath,
                  violationCrops: (v.violationCrops ?? []).map(c => ({
                    id: c.id,
                    boundingBox: c.boundingBox,
                    rules: c.rules,
                    elements: c.elements,
                    suggestedCommands: c.suggestedCommands,
                    imagePath: c.imagePath
                  }))
                }))
              },
              null,
              2
            )
          );
        } else {
          // Multi-target --json key set (pinned, review round 0, Major #4):
          //   persist  -> status, outputFile, targetProvider, tileDimensions,
          //               per-page counts (pages[]), totalViolations,
          //               heuristicViolations, penpotDeltas, designMdDeltas?,
          //               suggestedImpeccableCommands (aggregated, deduped)
          //   drop     -> url (ambiguous with N targets), viewports (per-page
          //               viewports live in each FailureEntry inside the payload;
          //               a top-level concatenated array would be lossy/ambiguous)
          //   add      -> pages[] (per-page url/testId/counts/status), totalViolations
          console.log(
            JSON.stringify(
              {
                status: 'success',
                outputFile,
                targetProvider: provider,
                tileDimensions: validated.tileDimensions,
                pages: pagesSummary,
                totalViolations: allViolations.length,
                heuristicViolations: allViolations,
                penpotDeltas: allPenpotDeltas,
                ...(allDesignMdDeltas.length > 0 ? { designMdDeltas: allDesignMdDeltas } : {}),
                suggestedImpeccableCommands
              },
              null,
              2
            )
          );
        }
      } else if (targets.length === 1) {
        // Single-target human line: byte-for-byte backward compatible.
        console.log(
          `[ZeroVisual] Design QA audit complete for ${targets[0]}. Violations: ${allViolations.length}, Penpot deltas: ${allPenpotDeltas.length}, DESIGN.md deltas: ${allDesignMdDeltas.length}. Wrote: ${outputFile}`
        );
      } else {
        // This block only runs when failedPages.length === 0, so every entry is
        // status 'ok' — a partial failure suppresses this summary and loud-fails
        // below instead (no dead FAILED branch; review round 1, Nit #1).
        const perPageList = pagesSummary.map(p => `${p.url} (${p.violationCount} violations)`).join(', ');
        console.log(
          `[ZeroVisual] Design QA audit complete for ${targets.length} page(s): ${perPageList}. Total: ${allViolations.length} violations, ${allPenpotDeltas.length} Penpot deltas, ${allDesignMdDeltas.length} DESIGN.md deltas. Wrote: ${outputFile}`
        );
      }
      // Every page succeeded: hand the validated payload back to the caller.
      return validated;
    }
  }

  // Loud-fail when any page failed (partial or all). A single failed target
  // already threw inside the loop; this covers multi-target partial/all failures.
  // Name every failed URL joined "; " in input order (review round 0, Nit #7) and
  // exit non-zero. Successful pages' payload + artifacts are already written
  // above (failures.length > 0), so the partial-results note keys off that.
  const detail = failedPages.map(p => `${p.url} (${p.error})`).join('; ');
  const partial = failures.length > 0 ? ` Partial results written to ${outputFile}.` : '';
  throw new Error(
    `[ZeroVisual] design-qa: ${failedPages.length} of ${targets.length} page(s) failed to navigate: ${detail}.${partial}`
  );
}

export const designQaCommand = defineCommand({
  meta: {
    name: 'design-qa',
    description:
      'Audit a live URL against deterministic UI heuristics, rendered AI-slop detectors, DESIGN.md, and Penpot tokens'
  },
  args: {
    url: {
      type: 'string',
      alias: 'u',
      required: true,
      description:
        'Live local or staging URL to audit (e.g. http://localhost:3000). Audit multiple pages in one run by repeating --url or comma-separating values; URLs containing a comma must use repeated --url flags.'
    },
    penpot: {
      type: 'string',
      description: 'Path to Penpot SVG or JSON token export'
    },
    designMd: {
      type: 'string',
      description: 'Path to DESIGN.md file (auto-discovered in workspace if omitted)'
    },
    maxCrops: {
      type: 'string',
      default: '4',
      description: 'Maximum clustered 1-tile WebP violation crops per viewport (default: 4)'
    },
    output: {
      type: 'string',
      alias: 'o',
      default: './test-results',
      description: 'Directory where design-qa-ready.json will be saved'
    },
    provider: providerArg('openai'),
    lowTokenMode: lowTokenModeArg,
    json: jsonArg('Output concise JSON audit summary (with WebP file paths) to stdout')
  },
  async run({ args }) {
    const provider = TargetProviderSchema.parse(args.provider);
    const maxCrops = parseInt(String(args.maxCrops ?? '4'), 10);
    await runDesignQaCommand({
      url: args.url as string | string[],
      penpotPath: args.penpot,
      designMdPath: args.designMd,
      maxCrops: Number.isNaN(maxCrops) ? 4 : maxCrops,
      outputDir: args.output,
      provider,
      lowTokenMode: args.lowTokenMode,
      json: args.json
    });
  }
});
