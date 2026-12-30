---
type: 'Reference'
title: 'Core Architecture'
description: 'ZeroVisual core architecture: the deterministic zero-LLM pipeline — provider tile math, diff detection, image optimization, DOM context extraction, the 26-rule heuristic linter, design-token diffing, site-wide --crawl page discovery, cross-run --compare baseline tracking, and the CLI/Playwright surfaces.'
tags: [architecture, core, cli, playwright, provider-math, heuristic-linter, site-discovery]
openwiki_generated: true
verified:
  - by: openwiki/0.9.0
    at: 2026-12-30T22:21:52.644Z
sources:
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-c9b68c1ec65785fb8f874561
    resource: repo://src/cli/commands/design-qa.ts
  - id: openwiki-source-f4874f04d7b55b2f5a9978ba
    resource: repo://src/cli/commands/fs-helpers.ts
  - id: openwiki-source-0181d768c7efe6c172eaed40
    resource: repo://src/cli/commands/regression.ts
  - id: openwiki-source-69f1465f9bd0baca2064728f
    resource: repo://src/cli/index.ts
  - id: openwiki-source-eddba91d2d5c641379f3938c
    resource: repo://src/cli/version.ts
  - id: openwiki-source-74d89e626d0444658a922521
    resource: repo://src/core/baseline.ts
  - id: openwiki-source-d3d638c0026b8fe6e9621201
    resource: repo://src/core/dom-extractor.ts
  - id: openwiki-source-456bd70f796d43364f64dac6
    resource: repo://src/core/heuristic-linter.ts
  - id: openwiki-source-1afa574ad18f7e63b9aa7c5a
    resource: repo://src/core/image-optimizer.ts
  - id: openwiki-source-c73b291419f20c4ef5f5d390
    resource: repo://src/core/provider-math.ts
  - id: openwiki-source-fcfa378919a67d3878b7c601
    resource: repo://src/core/schema.ts
  - id: openwiki-source-34b234c53ef59b55dfa55d41
    resource: repo://src/core/site-discovery.ts
  - id: openwiki-source-b3203f45d5742ba3cdb014a9
    resource: repo://src/core/url-keys.ts
  - id: openwiki-source-22b1ee49eff2753449fdd489
    resource: repo://src/reporter/fixture.ts
  - id: openwiki-source-a32c2dfada562f1cb536dd07
    resource: repo://src/reporter/playwright-reporter.ts
generated: { by: 'hermes', at: '2026-12-30T22:21:52.644Z' }
---

# Core Architecture

ZeroVisual's core is a **deterministic, zero-LLM layer**: pixel diff analysis, provider-aware image resizing, DOM context extraction, and rule-based design linting. No LLM API is called; only when a failure is detected does the pipeline hand an optimized, compact payload to an AI agent. All data crossing the agent boundary is Zod-validated (`src/core/schema.ts`) before it is written to disk.

## Module map

| Module                         | Role                                                                                                                                                                                                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/schema.ts`           | Zod schemas + inferred types for every cross-boundary structure                                                                                                                                                                                                      |
| `src/core/provider-math.ts`    | Dependency-free tile/patch/token math per VLM provider (browser-safe, no sharp)                                                                                                                                                                                      |
| `src/core/image-optimizer.ts`  | sharp-backed diff detection, crop + resize pipeline, WebP encoding                                                                                                                                                                                                   |
| `src/core/dom-extractor.ts`    | Browser-side DOM context capture and page-level heuristic audit                                                                                                                                                                                                      |
| `src/core/heuristic-linter.ts` | 26 deterministic design-QA rules (contrast, spacing, AI-slop, render integrity)                                                                                                                                                                                      |
| `src/core/design-md-parser.ts` | DESIGN.md token extraction + tolerant DOM diffing                                                                                                                                                                                                                    |
| `src/core/penpot-parser.ts`    | Penpot SVG/JSON and W3C DTCG token parsing + DOM diffing                                                                                                                                                                                                             |
| `src/core/schema-generator.ts` | Emits `output.schema.json` verdict schemas for the bundled agent skills                                                                                                                                                                                              |
| `src/core/site-discovery.ts`   | Site-wide page discovery for `design-qa --crawl`: sitemap-first + bounded same-origin BFS, hard cap 25 pages — internal module, intentionally NOT in the public barrel                                                                                               |
| `src/core/baseline.ts`         | Cross-run baseline persistence for `design-qa --compare`: per-site latest audited violation counts (`<outputDir>/baselines/<siteKey>.json`, latest-state semantics) + per-page added/fixed/worsened deltas — internal module, intentionally NOT in the public barrel |
| `src/core/url-keys.ts`         | Shared `normKey`/`originOf` URL normalization — the single source of truth for the normalized page keys used by BOTH crawl dedup and baseline matching — internal module, intentionally NOT in the public barrel                                                     |

## Provider tile math

`PROVIDER_SPECS` in `provider-math.ts` is the single source of truth for per-provider tile dimensions, patch sizes, and token costs:

| Provider  | Tile (px) | Patch (px) | Tokens/patch | Base tokens | Low-token tile |
| --------- | --------- | ---------- | ------------ | ----------- | -------------- |
| openai    | 512×512   | 512        | 170          | 85          | —              |
| anthropic | 504×504   | 28         | 1            | —           | —              |
| qwen      | 504×504   | 28         | 1            | —           | —              |
| gemini    | 768×768   | 768        | 258          | —           | 384×384        |
| gemma     | 768×768   | 768        | 258          | —           | 384×384        |
| llama     | 560×560   | 560        | 324          | —           | —              |
| mistral   | 512×512   | 16         | 1            | —           | —              |
| deepseek  | 384×384   | 384        | 576          | —           | —              |
| local     | 448×448   | 28         | 1            | —           | custom         |

`getProviderDimensions(provider, lowTokenMode?, custom?)` resolves the tile max (local honors `customDimensions`; gemini/gemma halve in low-token mode), and `estimateVisionTokens` computes `(baseTokens ?? 0) + ceil(w/patch) * ceil(h/patch) * tokensPerPatch`. Both default to `DEFAULT_TARGET_PROVIDER` (`'anthropic'`) when no provider is passed, and the module also exports shared `fitToTile`/`percentSavings`/`savingsPct` helpers reused by the benchmark and CLI. The module is intentionally dependency-free so the docs-site TokenCalculator can import it in the browser; it is re-exported through `image-optimizer.ts`.

## Diff detection and image optimization

`detectDiffBoundingBox(imageBuffer, { padding?, diffPixelMatcher? })` scans raw RGBA (via `sharp().ensureAlpha().raw()`) with a pluggable matcher — default flags red-diff (R≥190, G≤100, B≤120), magenta/rose, and high-saturation red-dominant pixels. It tracks min/max bounds, falls back to the full image when no diff pixels exist, applies clamped padding (default 32px), and returns the box plus `diffPixelCount`, `totalPixels`, and `diffPixelRatio` (capped at 1.0).

`optimizeImageForProvider(buffer, { provider, lowTokenMode, customDimensions, cropBox, quality })` then: (1) crops to the clamped box if supplied, (2) resizes with `fit: 'inside'` and `withoutEnlargement: true` — **never upscales** — into the provider tile rectangle, (3) encodes WebP at quality (default 80; finite out-of-range or non-integer values are clamped into 1–100 before reaching sharp), returning `dataUri`, `buffer`, final dimensions, `provider`, and `tileDimensions`.

## DOM context extraction

- `captureDomContext(page, selectorOrBox?, options?)` — used by the fixture on a failing test. Resolves a CSS selector or the element at a `BoundingBox` center via `elementFromPoint`, then one `page.evaluate` reads 35 allowed computed-style properties, resolves the effective background by walking up the DOM, and collects accessibility attributes. Back in Node it attempts `locator.ariaSnapshot()` (synthetic `- <tag> "<selector>"` fallback) and runs `lintElementHeuristics` inline.
- `auditPageHeuristics(page, options?)` — full-page scan for design-qa. In-browser it selects up to **250 candidate elements** (all interactive elements; containers only if they have a visual surface or direct text) and computes per-element signals: card-ness, nested-card, icon-tile-above-heading, banned-eyebrow, heading-rhythm spacing, broken images, unintended text overflow, hidden-at-rest, column-overflow-imbalance. Per-element `data-impeccable-ignore` / `data-zerovisual-ignore` attributes and a global `ignoreRules` list are respected. Back in Node it runs per-element lint plus the two page-level rules that need the full element set: `FLAT_TYPE_HIERARCHY` and `DESIGN_SYSTEM_DRIFT`.

Browser-side helpers (`getEffectiveBg` / `applyEffectiveBgFallback`) are injected as a string and instantiated with `new Function`; under Playwright/CDP this bypasses page CSP. Heavy math (color, contrast) stays in Node.

## Heuristic design-QA linter

`HeuristicRuleSchema` defines **26 rules** in six categories — accessibility (CONTRAST, TAP_TARGET, ACCESSIBILITY, FOCUS_VISIBLE), layout (SPACING_GRID, LAYOUT_OVERFLOW, CRAMPED_PADDING), typography (TYPOGRAPHY_SCALE, FLAT_TYPE_HIERARCHY, HEADING_RHYTHM, LINE_LENGTH), ai-slop (AI_SLOP_COLOR, GRADIENT_TEXT, DARK_GLOW, SIDE_TAB_BORDER, GRAY_ON_COLOR, NESTED_CARDS, ICON_TILE_STACK, BANNED_EYEBROW, EMOJI_ICON), render-integrity (TEXT_OCCLUSION, CLIPPED_OVERFLOW, BROKEN_IMAGE, HIDDEN_AT_REST, COLUMN_OVERFLOW), and design-system (DESIGN_SYSTEM_DRIFT). `RULE_METADATA` pins each rule's category, severity, suggested `/impeccable` command, and waiver aliases.

`lintElementHeuristics` runs per element in fixed order: WCAG 2.1 contrast (4.5:1 normal, 3.0:1 large text, alpha-composited over canvas), 4px spacing-grid check (0/1/2px exempt), 44×44px tap targets on mobile, typography scale (≥12px, ≥16px body, line-height ≥1.4), focus visibility, mobile overflow, a11y attributes, then four slop/integrity suites (surface & color slop; scaffold/structure slop; typography & rhythm slop; rendered visual integrity). `parseColor` normalizes hex/rgb(a)/hsl(a)/oklch/oklab/named colors, falling back to black on parse failure.

Violations are waived when the rule or an alias appears in element/ancestor `data-*-ignore` attributes or in `.impeccable/config.json` → `detector.ignoreRules` (`*`/`all` waives everything; malformed config is ignored silently).

`clusterViolationBoundingBoxes` merges boxes intersecting within 96px (skipping boxes covering ≥90% of the viewport), sorts clusters by severity weight (critical 3 / warning 2 / advisory 1) then violation count, and returns up to `maxCrops` (default 4) with 32px context padding — used by the design-qa command to build 1-tile violation crops.

## Design-token diffing

- `parseDesignMd` extracts colors (all CSS syntaxes, deduped by RGB), font families, radius values, and font-size ramps, plus two exemption flags (`allowsVioletPalette`, `allowsHardOffsetShadow` for neobrutalist). Discovery order: `DESIGN.md`, `.impeccable/DESIGN.md`, `docs/DESIGN.md`. `diffDesignMdAgainstDom` matches tolerantly: font containment, EUCLIDEAN RGB distance ≤22, radius within 2px, font size within 1px.
- `parsePenpotTokens(content, 'svg'|'json'|'dtcg')` parses Penpot SVG exports (`fast-xml-parser`), Penpot JSON node bundles, or W3C DTCG `$value`/`$type` trees (token paths become CSS selectors). `diffPenpotAgainstDom` normalizes both sides (colors → `rgb()`, dimensions → rounded px, normal/bold → 400/700) and reports mismatches as `PenpotDelta[]`.

## CLI and Playwright surfaces

Both execution surfaces wrap the same core and emit the same Zod-validated `TriagePayload`.

- **CLI wiring** (`src/cli/index.ts`): a citty app whose root registers `regression`, `design-qa`, `optimize`, `estimate`. Both bins (`zerovisual`, `zerovisual-optimize`) point at `dist/cli/index.js`; when launched as `zerovisual-optimize`, `runMain` executes `optimizeCommand` directly, skipping the subcommand layer. Every command parses `--provider` through `TargetProviderSchema` and shares `--provider`/`--lowTokenMode`/`--json`; each also exposes a programmatic `run*Command` entry point used by tests and skills. `--version` is derived at runtime from `package.json` (`src/cli/version.ts`, read via `createRequire` so it never freezes a build-time value), and unrecognized `--option` tokens are warned on stderr before dispatch (`src/cli/unknown-args.ts`).
- **`regression`**: fails loudly before any scanning when the `--input` directory does not exist — it throws `[ZeroVisual] --input path does not exist: <dir>` and exits non-zero (a typo'd path or a CI job that never produced test artifacts can no longer silently exit 0). Otherwise it recursively finds `*-diff.png`/`diff.png` under `--input` (default `./test-results`); an existing-but-empty dir remains a genuine clean result: it prints "No visual diff files (*-diff.png) found in <dir>. Zero tokens consumed." and writes nothing. `--output` honors a dual contract: a path ending in `.json` that is not an existing directory is the exact payload file (parents created; WebP artifacts land under `<dirname>/artifacts/`), anything else — including an existing `*.json` directory — keeps directory semantics (`<dir>/triage-ready.json` + `<dir>/artifacts/`); the default stays `./test-results`. The existing-directory check is the shared `isExistingDirectory` helper (`src/cli/commands/fs-helpers.ts`, #115). Per file: detect diff box → crop/resize to the provider tile grid → WebP under `<outputDir>/artifacts/<testId>-<project>-diff.webp`, with optional `-actual`/`-expected` companions embedded via the shared `collectCompanionImages` helper. `testId` and `project` are inferred from the result-directory name (viewports of one test collapse into one `FailureEntry.viewports[]`). Because there is no live page, the artifact carries a synthesized placeholder `ariaSnapshot` and `computedStyles: { display: 'block' }`.
- **`design-qa`**: audits one or more `--url` targets at two fixed viewports (Desktop 1440×900, Mobile 390×844) in a single browser lifecycle (site-wide audit since #111). When `--crawl <depth>` is passed (since #116), the parsed `--url` targets become discovery seeds instead: `src/core/site-discovery.ts` builds the audit set sitemap-first — for each unique seed origin it fetches `<origin>/sitemap.xml` and counts only `<urlset><url><loc>` entries, unioning same-origin locs across every usable seed sitemap (a shared origin is fetched once) — with a bounded same-origin BFS link-crawl fallback up to `depth` hops (pages at hop == depth are audited but not expanded). Seeds are always audited first, the full audit set is hard-capped at 25 pages (`DEFAULT_DISCOVERY_MAX_PAGES`; `capped` is true iff the candidate set exceeded the cap at stop time), and dedup keys are normalized on BOTH sides (parse + strip fragment + `.href`) so a self-link `"/"` can never double-audit the root (#117). `--crawl` is declared WITHOUT a default (explicit runs stay byte-for-byte compatible), a repeated `--crawl` flag is a loud error, and a non-positive-integer depth throws `[ZeroVisual] design-qa: invalid --crawl value: must be a positive integer (link hops, e.g. --crawl 2)` before any mkdir, browser launch, or network. Crawl runs always take the multi-target output shape even when discovery yields one page; `--json` adds a stdout-only `discovery` metadata field (`source`/`depth`/`discoveredCount`/`capped`) while the on-disk `design-qa-ready.json` payload schema is unchanged; a human discovery line prints only when not `--json`. `--url` accepts a single URL, a comma-separated list, or repeated `--url` flags — citty collects repeated flags into `string[]`, and each array entry is ONE atomic target that is never split on commas, so a URL containing a comma must use repeated flags. Segments are trimmed, deduplicated, and validated as parseable absolute URLs: an unparseable segment throws `[ZeroVisual] design-qa: invalid --url target (not a parseable absolute URL): <segment>` (a comma-containing URL passed via the comma form fails loudly instead of being silently truncated), and a present-but-empty `--url` throws a distinct `Invalid --url: no targets after parsing` error. Each target gets a unique `design-qa-<url-slug>` testId — natural-slug collisions get numeric suffixes (`-2`, `-3`, …) checked against the whole run's used set, so suffixed forms can never collide. Explicit design-input paths are validated with the same fail-loud contract as `regression --input` (since #109): an explicitly passed `--penpot` or `--designMd` file that does not exist throws `[ZeroVisual] --penpot path does not exist: <path>` (or the `--designMd` variant) before any mkdir or browser launch — no payload and no artifacts are written, so a typo'd design export can no longer produce a false-clean audit. Penpot tokens are parsed once before the per-page loop; per-page Penpot/DESIGN.md deltas are diffed against each page's OWN computed styles (merged across that page's viewports only), so one page's styles can never produce a false delta against another page. Since #125, every run with at least one successful page also persists the current per-page heuristic-violation counts to `<outputDir>/baselines/<siteKey>.json` — the site's LATEST audited state (latest-state semantics; plain runs included, so a later `--compare` always has something to diff against; a failed page is absent from `failures`, so a partial run persists only the successful pages). `--compare` loads that baseline BEFORE the refresh and reports per-page rule-level deltas (`added` / `fixed` / `worsened`; `fixed` is a strict decrease including a drop to zero) in the human summary and a `compare` key of the `--json` output — the key appears ONLY when `--compare` is set, so plain single-target runs stay byte-for-byte compatible; a first run with no baseline (or a corrupt/incompatible sidecar) skips the diff with a pinned note and still persists a fresh baseline. The site key is the slugified origin of the first target, and pages are matched on the shared `normKey` form (`src/core/url-keys.ts`, internal module — not in the public barrel) so baseline matching can never diverge from crawl dedup (`src/core/baseline.ts`, also internal). It launches its own headless Chromium unless a `browserInstance` is injected (the test seam); a self-launched browser is always closed in `finally`, an injected one never, and a page that fails to navigate is closed before moving on to the next target. Per target per viewport it runs `auditPageHeuristics` + `captureDomContext` + a 1-tile above-the-fold WebP, plus up to `maxCrops` clustered violation crops when violations carry boxes; artifacts are page-scoped (`<testId>-<viewport>.webp`, no cross-page name collisions). Output: one `FailureEntry` per page (that page's violations, viewports, and deltas in `designContext`), written to `design-qa-ready.json` only when at least one page succeeded — an all-pages-failed run leaves nothing misleading behind. Navigation failure: a single explicit target (no `--crawl`) that still will not load after both the `load` and `domcontentloaded` attempts throws `[ZeroVisual] design-qa: failed to navigate to <url> (<reason>) — audit aborted` and writes nothing (byte-for-byte backward compatible); a multi-target run records the failed page, continues auditing the remaining targets, then exits non-zero naming every failed URL joined `"; "` in input order — successful pages' payload and artifacts are already on disk, so a partial run can never masquerade as a false green. `--json` output: single-target (no `--crawl`) shape is byte-for-byte backward compatible; multi-target (or any crawl run) emits `pages[]` (per-page url/testId/status/violation/penpot/designMd counts) and `totalViolations`, dropping the ambiguous top-level `url` and `viewports` keys (per-page viewports live inside each `FailureEntry`). Loads `.impeccable/config.json`; when `designSystemEnabled`, auto-discovers DESIGN.md unless `--designMd` overrides (omission is unchanged: no DESIGN.md candidate means the drift check is skipped and the audit exits 0); `--penpot` accepts an SVG or JSON token export.
- **`optimize`**: file or directory input (.png/.jpg/.jpeg/.webp/.bmp), skips `.optimized.` names for idempotent re-runs, defaults to provider `anthropic` and quality 80 (the CLI throws unless `--quality` is an integer 1–100; the shared library clamps instead); single-file + explicit `--output` treats the path as the exact output file unless it is an existing directory — an existing regular file is overwritten in place (no suffix appended), a missing path gains `.webp` only when it lacks the suffix (#114); everything else (an existing directory, or multiple inputs needing distinct names) writes `<name>.optimized.webp` (beside the input, or under `--output`), reporting byte/token savings. The existing-directory check behind both this and `regression`'s dual contract is the shared `isExistingDirectory` helper in `src/cli/commands/fs-helpers.ts` (#115).
- **`estimate`**: pure synchronous calculator — validates `--width`/`--height` as positive integers, reports original vs tile-constrained token counts and savings percent, no I/O.

**Playwright reporter** (`ZeroVisualReporter`, exported at the `zerovisual/reporter` subpath): config parsed by `ZeroVisualConfigSchema`. `onTestEnd` enforces the **Zero-Token Law** — passing tests resolve immediately; failing tests without a `*-diff.png`/`diff.png` attachment are skipped (non-visual failures are out of scope). Because Playwright does not await `onTestEnd`, each failure collection is tracked as a pending promise (rejections observed immediately, reported at finalization). Per failure it runs the same crop/resize/WebP pipeline through one shared provider-options binding, merges real DOM context from an optional `zerovisual-context.json` attachment (silent placeholder fallback), groups failures across projects by `normalizeTestId(titlePath)` into single `FailureEntry` viewports, and in `onEnd` awaits all pending collections (`Promise.allSettled`, warning per rejected collection) before validating the whole payload and writing `triage-ready.json`. `getAggregatedFailures()` exposes the internal map for tests.

**Fixture** (`src/reporter/fixture.ts`): extends Playwright's `test` with an auto fixture that, after the test body, calls `captureDomContext` and attaches `zerovisual-context.json` only when the test failed or timed out and the page is still open. `attachZeroVisualContext(page, testInfo, targetSelector?)` is the explicit variant — selector string only, defaulting to `'body'` (the former Locator branch was unimplemented and removed) — and returns `null` instead of throwing on capture errors. `expect` is re-exported so specs can switch from `@playwright/test` to `zerovisual` in one import. `isMobileViewport` comes from the project's `use.isMobile`.

## End-to-end failure flow

```
Playwright test fails → toHaveScreenshot() writes -diff.png
  → ZeroVisualReporter.onTestEnd: crop diff bbox, resize to provider tiles, write WebPs
  → (specs using zerovisual's test fixture) zerovisual-context.json attached
  → reporter merges real ariaSnapshot/computedStyles/violations when present
  → group by testId across viewports/projects
  → onEnd: TriagePayloadSchema.parse → triage-ready.json for the AI agent
```

## Invariants and gotchas

- **Zero-Token Law**: passing tests produce zero work; the reporter and CLI short-circuit them entirely.
- **No upscaling**: `withoutEnlargement: true` keeps small diffs small; `fit: 'inside'` preserves aspect ratio within the tile.
- **Schema validation is terminal**: every payload is `.parse()`d at its exit point (regression CLI, reporter `onEnd`, design-qa command) — a shape drift fails fast rather than writing a corrupt artifact.
- **CLI regression placeholders**: only the reporter path can carry real DOM context and heuristic violations; the standalone CLI always emits synthesized placeholders.
- **Default providers differ by command**: `estimate`/`optimize` default to `anthropic`; `regression`/`design-qa` default to `openai` — do not "unify" without checking intent.
- **Crawl output shape**: `--crawl` runs always use the multi-target `--json`/human shape (even a single discovered page) and carry stdout-only `discovery` metadata; the on-disk `design-qa-ready.json` schema never changes.
- **Artifact naming** is `<testId>-<safeProject>-{diff,actual,expected}.webp`; downstream tooling relies on the kebab-case slugs.
