---
type: 'Reference'
title: 'Testing, Benchmarking, Docs Site & Skills'
description: 'Operational surface of ZeroVisual: tsup build entries, the precommit gate, the worktree pre-start script, the Vitest suite and shared test helpers, the token-benchmark harness, the Astro docs site, bundled agent skills, and CI/release automation.'
tags: [operations, testing, benchmark, docs-site, skills, ci]
openwiki_generated: true
verified:
  - by: openwiki/0.9.0
    at: 2026-12-30T22:21:52.644Z
sources:
  - id: openwiki-source-9ab161c6e9774cf771b19ced
    resource: repo://.zerofactory/precommit.sh
  - id: openwiki-source-7ba85d03e60e21fb511c12b7
    resource: repo://.zerofactory/prestart.sh
  - id: openwiki-source-b0ba14be1452e631a6fd094b
    resource: repo://benchmark/provider.ts
  - id: openwiki-source-18ec773c1cc951952b87ea01
    resource: repo://benchmark/runner.ts
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-e356dfe8d531a53c52c1d49b
    resource: repo://skills/_shared/cli.mjs
  - id: openwiki-source-2a8e3785f33cdc5098e8fddb
    resource: repo://skills/zerovisual-regression/scripts/regression.mjs
  - id: openwiki-source-b3eab26b5be7a990bac0d6c3
    resource: repo://src/core/schema-generator.ts
  - id: openwiki-source-725d9e39b25334d3d3beffce
    resource: repo://tests/helpers/read-repo-file.ts
  - id: openwiki-source-c56c4f3cc23322b3fe3923a7
    resource: repo://tests/integration/cli-commands.test.ts
  - id: openwiki-source-e75f0bdc3c22554cb0567fe6
    resource: repo://tests/unit/prestart-script.test.ts
  - id: openwiki-source-fbadcd8591b65031efaaedce
    resource: repo://vitest.config.ts
  - id: openwiki-source-93e32ce595019b4da910d44d
    resource: repo://web/astro.config.mjs
  - id: openwiki-source-14e56945b7c632a3b335dcec
    resource: repo://web/package.json
generated: { by: 'hermes', at: '2026-12-30T22:21:52.644Z' }
---

# Testing, Benchmarking, Docs Site & Skills

## Build (`tsup`)

`tsup.config.ts` builds three ESM entries targeting `node20` with sourcemaps:

- **Library**: `src/index.ts` → `dist/index.js` with `.d.ts` emission (the published `main`/`module`).
- **CLI**: `src/cli/index.ts` → `dist/cli/index.js` with a `#!/usr/bin/env node` banner; backs both npm bins.
- **Reporter**: `src/reporter/index.ts` → `dist/reporter/index.js` with `.d.ts` emission; backs the `zerovisual/reporter` subpath export so Playwright configs can resolve the reporter without reaching into `dist/` (a missing subpath fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`).

`npm run build` runs tsup; `prepublishOnly` chains typecheck → test → build.

## Precommit gate (`.zerofactory/precommit.sh`)

Runs in three phases (default `all`; subcommands `format|build|test|install-hook`):

- **format** — `prettier --write --ignore-unknown .`, scoped to the main package via `.prettierignore` (`web/` excluded; `.github/` is in scope, so repo-wide Prettier can silently reformat issue templates — keep that out of task-scoped diffs).
- **build** — `npm run typecheck` (`tsc --noEmit`).
- **test** — `npm test` (vitest run).
- **install-hook** — symlinks the gate into `.git/hooks/pre-commit` (resolved via `git rev-parse --git-path hooks` for linked worktrees).

`ensure_deps()` hashes `package-lock.json` into `.node_modules-lock-hash` and runs `npm ci` only when the hash differs — worktrees ship without `node_modules`, so run `npm ci` (root only) once in a fresh worktree, and repeat gate runs are then cheap.

## Worktree pre-start (`.zerofactory/prestart.sh`)

Runs inside each Zero Factory task worktree (cwd=worktree, clean child env + `ZEROFACTORY_*` vars) immediately before the builder prompt is assembled (since #112). Contract: **exit 0** = ready — stdout (<4,000 chars) is injected into the builder prompt; **exit 1** = soft failure (hydration or baseline) — combined output is injected as a "Worktree Pre-Start Warning"; **exit 78** = `EX_CONFIG` hard block (node/npm missing from PATH, or node major below the `engines` floor of 20) — aborts the builder launch without spending any LLM tokens. Dependency hydration **copies** `node_modules` from the main checkout when the `package-lock.json` sha256 matches — never a symlink (`.gitignore`'s `node_modules/` trailing-slash directory-only pattern would make a symlinked `node_modules` an untracked artifact; `cp -a` keeps the relative `.bin` symlinks intact) — falling back to `npm ci --prefer-offline`, or `npm install` when the lockfile is missing (an anomaly it surfaces, not hides). It writes the same `.node_modules-lock-hash` marker as the gate's `ensure_deps()`, so a prestart-hydrated tree skips `npm ci` in `precommit.sh`; both artifacts are gitignored, keeping the tree git-clean. The baseline check is `npm run typecheck` only — the full Vitest suite and Prettier gate belong to `precommit.sh`. Idempotent: a cached tree (marker matches, no symlink) is a no-op. Pinned by `tests/unit/prestart-script.test.ts`: static source guards (bash preamble, copy-never-symlink, marker sharing) plus executed scenarios (cached path, copy-from-main hydration, lockfile drift → `npm ci`, baseline-failure tail injection, both exit-78 hard gates).

## Vitest suite

`vitest.config.ts` runs `tests/**/*.test.ts` in the node environment with `globals: true`; tests import from `../../src/...js` directly, so the suite exercises the source tree, not `dist/`. It also passes the root `tsconfig.json` verbatim as `esbuild.tsconfigRaw` so files under `web/` (which extend `astro/tsconfigs/strict`, unavailable at the root) transform without per-file tsconfig resolution.

- **`tests/helpers/`** — shared fixtures/utilities: `read-repo-file.ts` (the only sanctioned repo-file reader for source guards), `make-png.ts` (sharp PNG fixtures), `tmp-dir.ts`, `css-rule-body.ts`, `extract-function-source.ts`.
- **`tests/unit/`** — ~57 files (the full suite is 61 test files / 674 tests): core-module specs (`provider-math`, `image-optimizer`, `heuristic-linter`, `penpot-parser`, `schema`, `fixture`, `site-discovery`, `baseline`, `url-keys`, `fs-helpers`, `optimize`, …) plus drift guards pinning docs/README/package surfaces against the code (`cli-docs-flag-drift`, `cli-version`, `cli-reserved-alias`, `readme-provider-grid-drift`, `readme-dead-file-links`, `benchmark-summary-drift`, `tsconfig-benchmark-coverage`, `prestart-script`, `docs-style-props-drift`, web CSS/dead-asset guards).
- **`tests/integration/`** — `cli-commands.test.ts` drives `runRegressionCommand`/`runDesignQaCommand`/`runEstimateCommand` against real fixtures and validates outputs against `TriagePayloadSchema`; it also pins the fail-loud contracts of #107/#109: a missing `--input` dir rejects with `[ZeroVisual] --input path does not exist: <dir>` (no payload/artifacts written), an unreachable `--url` rejects with `[ZeroVisual] design-qa: failed to navigate to <url> (<reason>) — audit aborted` after both `load` and `domcontentloaded` goto attempts, and a missing explicit `--penpot`/`--designMd` file rejects with `[ZeroVisual] --penpot path does not exist: <path>` (or the `--designMd` variant) before any browser launch — in all cases no false-green success JSON is emitted, while the omitted `--designMd` auto-discovery fallback stays clean (no DESIGN.md candidate → drift check skipped, exit 0). Since #111 it additionally pins the multi-URL site-wide audit: two URLs in one run produce one `FailureEntry` per page with page-scoped artifacts and aggregated counts; a single `--url` stays byte-for-byte backward compatible (same payload, artifact names, summary); one unreachable URL among valid targets exits non-zero naming every failed URL while the valid page's payload/artifacts are still written; the multi-target `--json` shape carries `pages[]` + `totalViolations` and drops the top-level `url`/`viewports`; testIds stay unique even when a later natural slug collides with an earlier suffixed form; a comma-containing URL segment is rejected loudly instead of silently truncated; repeated `--url` flags are atomic targets (a comma inside a URL survives the split); a present-but-empty `--url` throws a distinct message; and duplicate URLs collapse to the single-target output format. Since #116 it also pins the `--crawl` site-wide discovery contract: discovery replaces the audit set (seeds audited first), sitemap-first with a bounded same-origin BFS fallback, the 25-page cap (`capped` flag), crawl runs always use the multi-target output shape even for a single discovered page, `--json` carries stdout-only `discovery` metadata, an injected `crawlFetcher` is never invoked on explicit (no-`--crawl`) runs, and invalid (`0`/`-1`/NaN/non-integer) or repeated `--crawl` values fail loudly before any side effect. Since #125 it also pins the cross-run baseline & `--compare` contract: every run with at least one successful page persists per-page rule counts to `<output>/baselines/<siteKey>.json` (latest-state semantics, plain runs included); a first `--compare` run with no baseline skips the diff with a pinned note and still writes the payload + a fresh baseline (exit 0); a second run against unchanged state reports zero deltas; a violation introduced between runs is reported as `added` on the correct page and a fix as `fixed` (the baseline is refreshed to the latest run, payload schema unchanged); a partial run persists only the successful pages, so the next full run reports the missing page as `added` (no false "removed"); the `compare` key appears in the `--json` shape ONLY when `--compare` is set (plain runs emit no `compare` key — the additive baseline sidecar is the only new artifact); and `--compare --crawl` shares the per-site baseline via post-discovery origins. `reporter-aggregation.test.ts` exercises `ZeroVisualReporter` with synthetic `TestCase`/`TestResult` objects, asserting multi-viewport aggregation and `triage-ready.json`.

Benchmark and integration paths import shared code from `src/` directly (never the gitignored `dist/` build artifact), and `tsconfig.json` includes `benchmark/**/*.ts` so the typecheck gate covers the harness.

## Token-benchmark harness (`benchmark/`)

Standalone A/B evaluation of token savings without an LLM SDK — calls an OpenAI-compatible chat endpoint over plain `fetch`.

- **`provider.ts`** — single source of truth for benchmark config: `classifyProvider(model)` → `qwen|gemini|local`, `readBenchmarkEnv()` (parses `benchmark/.env`; skips blanks/comments, preserves embedded `=`), `listCaseDirs()`, and the pinned `DEFAULT_AGENT_MODEL`, `BENCHMARK_WEBP_QUALITY` (85), `BENCHMARK_CROP_PADDING_PX` (32) constants. Shared by `runner.ts` and `export-web-data.ts` so classification and case discovery cannot drift.
- **`generate-dataset.ts`** (`npm run benchmark:dataset`) — renders 11 cases (6 synthetic HTML pairs + 5 real sites) with Playwright headless Chromium, writes `baseline.png`/`actual.png`/`diff.png` (sharp raw-pixel comparison, threshold >15/channel, Playwright magenta `#ff00ff`) plus `metadata.json` with `groundTruth` and a verified `expectedBoundingBox` under `benchmark/testdata/<id>/`.
- **`runner.ts`** (`npm run benchmark`) — per case, two modes: **A** sends the raw full-viewport PNG; **B** runs `detectDiffBoundingBox` → `optimizeImageForProvider` (crop + tile-downscale WebP, quality 85) using the classified provider. Both call the VLM with a fixed QA prompt; `callVlmWithRetry` retries 429/5xx and transient image 400s with backoff + jitter. Accuracy scores via keyword match against ground truth (element ≤35, defect ≤35, root-cause/fix ≤30; `defectFound` at score ≥ 50). Writes `benchmark-summary.json`, `benchmark-report.md`, and per-run session JSONs under `benchmark/results/sessions/`.

The benchmark needs a VLM endpoint (+ optional keys) in `benchmark/.env` — a manual dev tool, not part of CI. `export-web-data.ts` converts results into `web/public/benchmark-data/` + `web/src/data/benchmark-sessions.json` for the docs site, threading each case's `url` through the export (the hardcoded `getDomainForCase()` lookup was deleted); README, the benchmarks guide, and the docs homepage regenerate from that JSON under a drift test.

## Docs site (`web/`)

`web/` is a private sub-package (own `package.json`, Astro 7 + Starlight, Tailwind v4, KaTeX); the root proxies it via `docs:dev`/`docs:build`/`docs:preview`, and its build is **not** part of the root typecheck/vitest gate. Notable pieces:

- `TokenCalculator.astro` imports the repo's authoritative `src/core/provider-math.ts` directly (`vite.fs.allow` whitelists the repo root), so it shows the exact CLI tile math.
- `BenchmarkExplorer.astro` is a client-side explorer over `benchmark-sessions.json` with baseline/actual/diff/crop imagery from `web/public/benchmark-data/`.
- Gotcha: `astro build` can OOM at the Pagefind step ("memory allocation of 16 bytes failed" / EPIPE) in constrained environments — pre-existing, not a content regression.

## Bundled agent skills (`skills/`)

Published with the npm package. Each of `zerovisual-regression`, `zerovisual-design-qa`, `zerovisual-optimize` ships a `SKILL.md` rubric plus a thin `scripts/*.mjs` wrapper; the resolve-and-run logic lives once in `skills/_shared/cli.mjs` (`resolveLocalCli`/`runZerovisualCli`): repo-local `dist/cli/index.js`, cwd `dist/`, or `node_modules/zerovisual`, falling back to `npx --yes zerovisual`. Wrappers forward all arguments and exit with the CLI's status — no logic lives in them. `writeSkillSchemas()` (regenerated by `tests/unit/skills-generation.test.ts`) keeps the committed `output.schema.json` verdict schemas in sync with `RegressionVerdictSchema`/`DesignQaVerdictSchema`.

## CI & release automation (`.github/workflows/`)

- **`ci.yml`** — on push/PR to `main`: a Lint & Format job (typecheck + `prettier --check`, Node from `.nvmrc`, npm cache) and a Build & Test matrix job (Node 20/22: `npm run build` + `npm test`).
- **`release.yml`** — on push to `main` (or `workflow_dispatch` with `bump` + `dry_run` inputs): automated semver bumping (`npm version`) and npm publish (`--provenance`, `NPM_TOKEN` secret), migrated from tag-push to main-branch execution so the version bump and publish happen in one flow. `benchmark/results/` artifacts are gitignored so release runs never carry stale session data.
