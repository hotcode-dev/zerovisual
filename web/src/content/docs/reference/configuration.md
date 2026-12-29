---
title: Configuration & CLI Flags
description: Exhaustive reference for Playwright reporter options and CLI commands.
sidebar:
  order: 1
---

This page provides the complete parameter reference for ZeroVisual's Playwright Custom Reporter and CLI commands.

---

## 1. Playwright Custom Reporter Options

Configure the reporter in `playwright.config.ts`:

```typescript
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: [
    ['list'],
    ['zerovisual/reporter', {
      targetProvider: 'anthropic',
      lowTokenMode: false,
      padding: 32,
      outputDir: './test-results',
      customDimensions: undefined
    }]
  ]
});
```

### Options Reference Table

| Property | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `targetProvider` | `'openai' \| 'anthropic' \| 'gemini' \| 'gemma' \| 'qwen' \| 'llama' \| 'mistral' \| 'deepseek' \| 'local'` | `'openai'` | Target Vision LLM provider. Selects the exact tile grid downscaling dimensions (e.g., 504px for Anthropic/Qwen, 512px for OpenAI/Mistral, 768px for Gemma/Gemini, 560px for Llama 3.2 Vision, 384px for DeepSeek-VL). |
| `lowTokenMode` | `boolean` | `false` | When `true`, enables aggressive downscaling (e.g., reduces Gemma/Gemini from 768×768 to 384×384) to cut token consumption and latency in half. |
| `padding` | `number` | `32` | Number of context pixels added around all four edges of the diff bounding box. Clamped to image boundaries. |
| `outputDir` | `string` | `'./test-results'` | Directory where the generated `triage-ready.json` artifact bundle will be written upon test completion. |
| `customDimensions` | `{ width: number; height: number }` | `undefined` | Overrides the provider grid with explicit bounding box limits when using custom local or fine-tuned vision models. |

---

## 2. CLI: `zerovisual regression`

Triages and packages existing Playwright test results from disk without rerunning tests.

```bash
npx zerovisual regression [options]
```

### Command Flags

| Flag | Shorthand | Type | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `--input` | `-i` | `string` | `'./test-results'` | Path to the directory containing Playwright test run output and failure diffs. |
| `--output` | `-o` | `string` | `'./test-results'` | Destination for the generated triage JSON bundle. When the path ends in `.json` and is not an existing directory, the bundle is written to exactly that file (parent dirs are created, WebP artifacts under its sibling `artifacts/` folder); otherwise the path is treated as a directory and the bundle is written to `<dir>/triage-ready.json` with artifacts in `<dir>/artifacts/`. |
| `--provider` | `-p` | `string` | `'openai'` | Target vision provider (`openai`, `anthropic`, `gemini`, `local`, `qwen`, `gemma`, `llama`, `mistral`, `deepseek`). |
| `--lowTokenMode` | | `boolean` | `false` | Enable aggressive low-token mode (e.g. 384×384 for Gemma/Gemini). |
| `--padding` | | `number` | `32` | Context padding in pixels around the diff bounding box. |
| `--json` | | `boolean` | `false` | Output concise JSON triage summary (with WebP file paths) to stdout. |

### Exit behavior

`zerovisual regression` exits non-zero (printing `[ZeroVisual] --input path does not exist: <dir>` to stderr) when the `--input` directory does not exist — e.g. a typo'd path or a CI job that never produced test artifacts. This is an intentional breaking change: a pipeline that ran `zerovisual regression` without ever creating the input directory (for example, all-green runs where Playwright wrote no `test-results/`) now fails loudly instead of silently exiting 0. An existing-but-empty input directory remains a genuine clean result: it prints `No visual diff files (*-diff.png) found in <dir>. Zero tokens consumed.` and exits 0.

---

## 3. CLI: `zerovisual design-qa`

Audits a live web page against 26 deterministic UI/UX and rendered AI-slop rules (WCAG 2.1 contrast, 8pt spatial grid, tap target size, gradient text, AI purple gradients, chromatic glow halos, side-tab borders, nested cards, icon-tile stacks, banned eyebrows, typography hierarchy, heading rhythm, line length, text occlusion, clipped overflow, broken images), auto-discovered **`DESIGN.md`** specifications, and optional Penpot design tokens.

```bash
npx zerovisual design-qa [options]
```

### Command Flags

| Flag | Shorthand | Type | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `--url` | `-u` | `string` | *Required* | The target URL to audit (e.g., `http://localhost:3000` or staging environment). Repeat `--url` (or comma-separate values) to audit multiple pages in one run. |
| `--designMd` | | `string` | Auto-discovered | Optional path to `DESIGN.md` (auto-discovered in `./DESIGN.md`, `./.impeccable/DESIGN.md`, or `./docs/DESIGN.md` if omitted). |
| `--penpot` | | `string` | `undefined` | Optional path to an exported Penpot SVG artboard, Penpot JSON, or W3C DTCG token file. |
| `--maxCrops` | | `number` | `4` | Maximum number of clustered 1-tile `.webp` violation crops generated per viewport (in addition to the 1-tile viewport overview). |
| `--crawl` | | `number` | *undefined* | Automatically discover same-origin pages from the `--url` seed(s): `<origin>/sitemap.xml` first, then a bounded BFS link-crawl fallback. A positive integer = link hops from the seed. Hard-capped at 25 pages. When omitted, only the explicit `--url` targets are audited. |
| `--output` | `-o` | `string` | `'./test-results'` | Directory where `design-qa-ready.json` and `./artifacts/*.webp` tiles are written. |
| `--provider` | `-p` | `string` | `'openai'` | Target vision provider (`openai`, `anthropic`, `gemini`, `gemma`, `qwen`, `llama`, `mistral`, `deepseek`, `local`). |
| `--lowTokenMode` | | `boolean` | `false` | Enable aggressive low-token downscaling for design screenshots. |
| `--json` | | `boolean` | `false` | Output concise JSON audit summary (including `suggestedImpeccableCommands`, `violationCrops`, and `designMdDeltas`) to stdout. |

### Multi-page audits

Repeat `--url` (or comma-separate the values) to audit several pages in a single run — one browser lifecycle, one aggregated `design-qa-ready.json` with a `FailureEntry` per page, and per-page WebP artifacts under `<output>/artifacts/` (page-scoped filenames, never colliding):

```bash
npx zerovisual design-qa \
  --url http://localhost:3000 \
  --url http://localhost:3000/pricing \
  --provider anthropic
# Equivalent: --url "http://localhost:3000,http://localhost:3000/pricing"
```

In the comma-separated form each value is split on commas, while a repeated `--url` flag is always one atomic target and is never split — so a URL that legitimately contains a comma must use repeated flags. A segment that is not a parseable absolute URL fails loudly instead of being silently truncated. The default and `--json` stdout summaries report per-page violation counts plus a site-wide total, with `suggestedImpeccableCommands` aggregated across pages.

### Site-wide page discovery (`--crawl`)

Pass `--crawl <depth>` to turn the `--url` target(s) into discovery *seeds* and audit a whole site from one root URL, with no hand-built page list:

1. **Sitemap first** — fetch `<origin>/sitemap.xml`. When it exists and parses as a `<urlset>`, its same-origin `<loc>` URLs (unioned with the seeds, which always stay first) become the audit set.
2. **BFS fallback** — otherwise (or when the sitemap is missing/unparseable/has no same-origin entries), collect same-origin `a[href]` links from each seed page and follow them up to `<depth>` link hops. Seeds are hop 0; pages at hop `== depth` are audited but not expanded.

Only same-origin `http(s)` URLs are fetched or audited — `mailto:`, `tel:`, `javascript:`, `data:`, and cross-origin/subdomain/port-mismatch links are skipped. Each distinct URL is audited exactly once (fragment-stripped dedup key), and the discovered set is hard-capped at 25 pages (`DEFAULT_DISCOVERY_MAX_PAGES`), counting the full audit set including seeds. The run summary reports the source, depth, discovered count, and whether the cap was hit — as a stdout-only `discovery` field in `--json` (the on-disk `design-qa-ready.json` payload schema is unchanged) and as a human `Site discovery (...)` line.

```bash
# Audit the root plus every same-origin page reachable within 2 link hops
npx zerovisual design-qa \
  --url http://localhost:3000 \
  --crawl 2 \
  --provider anthropic
```

A `--crawl` value that is not a positive integer (`0`, `-1`, `1.5`, `abc`, …) fails loudly with `[ZeroVisual] design-qa: invalid --crawl value: must be a positive integer (link hops, e.g. --crawl 2)` before the browser launches or any artifact is written. Repeating `--crawl` is not supported — pass a single depth.

### Exit behavior

`zerovisual design-qa` exits non-zero (printing `[ZeroVisual] design-qa: failed to navigate to <url> (<reason>) — audit aborted` to stderr) when the target URL cannot be loaded after both the `load` and `domcontentloaded` navigation attempts — e.g. a typo'd `--url` or a dev server that is not running. In that case no `design-qa-ready.json` payload is written and no `"status": "success"` JSON is emitted, so a false-green audit can no longer pass CI gates. The `domcontentloaded` fallback is still tried first for slow pages; only a total navigation failure aborts the audit.

Explicit design-input paths are validated with the same fail-loud contract: when an explicitly passed `--penpot` or `--designMd` file does not exist, the command exits non-zero (printing `[ZeroVisual] --penpot path does not exist: <path>` or `[ZeroVisual] --designMd path does not exist: <path>` to stderr) before any audit work starts — no `design-qa-ready.json` is written and no `"status": "success"` JSON is emitted, so a typo'd or missing design export can no longer produce a false-clean audit. Omitting `--designMd` is unchanged: DESIGN.md is auto-discovered in the workspace, and when no candidate exists the DESIGN.md drift check is simply skipped and the audit exits 0.

---

## 4. CLI: `zerovisual optimize` (or `zerovisual-optimize`)

Optimizes arbitrary screenshot images or directories of UI images to align with Vision LLM patch grids and downscales to WebP format.

```bash
npx zerovisual optimize <input-path> [options]
# Or using direct binary alias:
npx zerovisual-optimize <input-path> [options]
```

### Command Flags

| Flag | Shorthand | Type | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `input` | *(Positional)* | `string` | *Required* | Path to an image file or directory of images to optimize. |
| `--output` | `-o` | `string` | `undefined` | Output path for the optimized WebP file or directory. For a single input the path is used as the exact output file — an existing regular file is overwritten in place, and a missing path gains a `.webp` suffix only when it lacks one; directory semantics (`<dir>/<filename>.optimized.webp`) apply when the path is an existing directory or the input contains multiple files. Defaults to `<filename>.optimized.webp`. |
| `--provider` | `-p` | `string` | `'anthropic'` | Target vision provider (`openai`, `anthropic`, `gemini`, `local`, `qwen`, `gemma`, `llama`, `mistral`, `deepseek`). |
| `--lowTokenMode` | | `boolean` | `false` | Enable aggressive token downscaling (e.g. 384×384 for Gemma/Gemini). |
| `--quality` | `-q` | `number` | `80` | WebP compression quality (1-100). |
| `--json` | | `boolean` | `false` | Outputs JSON formatted statistics to stdout. |

---

## 5. CLI: `zerovisual estimate`

Calculates estimated Vision LLM tokens for raw vs. model-tile-aligned image resolutions across providers without encoding an image.

```bash
npx zerovisual estimate --width 1920 --height 1080 --provider anthropic --json
```

### Command Flags

| Flag | Shorthand | Type | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `--width` | `-w` | `number` | *Required* | Image pixel width (e.g., `1920`). |
| `--height` | | `number` | *Required* | Image pixel height (e.g., `1080`). |
| `--provider` | `-p` | `string` | `'anthropic'` | Target vision provider (`openai`, `anthropic`, `gemini`, `gemma`, `qwen`, `llama`, `mistral`, `deepseek`, `local`). |
| `--lowTokenMode` | | `boolean` | `false` | Enable aggressive low-token mode (e.g. 384×384 for Gemma/Gemini). |
| `--json` | | `boolean` | `false` | Outputs JSON formatted token estimate summary to stdout. |

