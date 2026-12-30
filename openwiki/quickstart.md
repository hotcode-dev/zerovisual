---
type: 'Reference'
title: 'Quickstart & Task Routing'
description: 'ZeroVisual quickstart: install/build/test commands, the CLI surface with per-command provider defaults, where to read by concern, and the conventions agents must follow.'
tags: [quickstart, cli, commands, conventions, routing]
openwiki_generated: true
verified:
  - by: openwiki/0.9.0
    at: 2026-12-30T22:21:52.644Z
sources:
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-c9b68c1ec65785fb8f874561
    resource: repo://src/cli/commands/design-qa.ts
  - id: openwiki-source-0181d768c7efe6c172eaed40
    resource: repo://src/cli/commands/regression.ts
  - id: openwiki-source-69f1465f9bd0baca2064728f
    resource: repo://src/cli/index.ts
  - id: openwiki-source-eddba91d2d5c641379f3938c
    resource: repo://src/cli/version.ts
  - id: openwiki-source-d1fbef09192ffbab6eff0bc2
    resource: repo://src/index.ts
generated: { by: 'hermes', at: '2026-12-30T22:21:52.644Z' }
---

# Quickstart & Task Routing

ZeroVisual is a zero-API-key TypeScript npm package (`zerovisual`, ESM, node ≥20) that pre-processes UI visual artifacts for Vision LLMs: a Playwright custom reporter + CLI that crop diff images to their bounding box, downscale them to the target model's exact vision tile grid, and attach scoped DOM context, so AI agents triage failures with far fewer vision tokens. A second mode audits a live URL against 26 deterministic design-QA heuristics (WCAG contrast, 8pt grid, tap targets, rendered AI-slop) and diffs the rendered DOM against DESIGN.md / Penpot / DTCG design tokens.

## Commands

| Task           | Command                                                                                |
| -------------- | -------------------------------------------------------------------------------------- |
| Install deps   | `npm ci` (single root `package.json`; worktrees ship without `node_modules`)           |
| Build          | `npm run build` (tsup → `dist/`, library + CLI + reporter entries)                     |
| Typecheck      | `npm run typecheck` (`tsc --noEmit`)                                                   |
| Test           | `npm test` (vitest, `tests/**/*.test.ts`; 674 tests across 61 files)                   |
| Watch tests    | `npm run test:watch`                                                                   |
| Precommit gate | `./.zerofactory/precommit.sh` (format → build → test; `install-hook` to wire into git) |
| Docs site      | `npm run docs:dev` / `docs:build` / `docs:preview` (Astro/Starlight in `web/`)         |
| Benchmark      | `npm run benchmark` (needs a VLM endpoint; `benchmark:dataset` to regenerate fixtures) |

## CLI surface

Built to `dist/cli/index.js`, exposed as two npm bins (`zerovisual`, `zerovisual-optimize`) and mirrored by the bundled agent-skill scripts:

```
zerovisual regression [--input ./test-results] [--output DIR|FILE.json] [--provider openai|anthropic|gemini|local|qwen|gemma|llama|mistral|deepseek] [--lowTokenMode] [--padding 32] [--json]
zerovisual design-qa --url <url>[,<url2>,...] [--penpot <svg|json>] [--designMd <path>] [--crawl <depth>] [--compare] [--maxCrops 4] [--output DIR] [--provider ...] [--json]
zerovisual optimize <file-or-dir> [--output PATH] [--provider anthropic] [--quality 80] [--json]
zerovisual estimate --width <w> --height <h> [--provider anthropic] [--lowTokenMode] [--json]
```

Outputs: `triage-ready.json` (regression/reporter) and `design-qa-ready.json` (design-qa), both Zod-validated against `TriagePayloadSchema`; WebP artifacts under `<output>/artifacts/`. Regression's `--output` also accepts an exact `.json` file path — the payload is written there and artifacts land under `<dirname>/artifacts/`. For `optimize`, a single-file explicit `--output` is the exact output file unless it is an existing directory: an existing regular file is overwritten in place (no suffix appended), a missing path gains `.webp` only when it lacks the suffix (#114). Since #111, `design-qa --url` accepts one or more targets — a comma-separated list or repeated `--url` flags (each repeated entry is atomic, so a URL containing a comma must use repeated flags) — audited in one browser run with one `FailureEntry` per page and page-scoped artifacts; the multi-target `--json` shape adds `pages[]` + `totalViolations` and drops the top-level `url`/`viewports`, while a single `--url` stays byte-for-byte backward compatible. Since #116, `design-qa --crawl <depth>` turns the `--url` target(s) into discovery seeds — `<origin>/sitemap.xml` first, then a bounded same-origin BFS link crawl as fallback, hard-capped at 25 pages; crawl runs always use the multi-target output shape (even for a single discovered page) and `--json` adds a stdout-only `discovery` metadata field (`source`/`depth`/`discoveredCount`/`capped`), while explicit no-`--crawl` runs stay byte-for-byte unchanged. Since #125, every `design-qa` run with at least one successful page also persists per-page heuristic-violation counts to `<output>/baselines/<siteKey>.json` (the site's latest audited state — latest-state semantics, plain runs included), and `--compare` diffs this run against that persisted baseline before refreshing it: per-page added/fixed/worsened rule deltas ride the human summary and a `compare` key of the `--json` output (present ONLY when `--compare` is set, so plain runs stay byte-for-byte compatible); a first run with no baseline (or a corrupt sidecar) skips the diff with a pinned note and still persists a fresh baseline. If any target fails to navigate, the run exits non-zero naming every failed URL (joined `"; "`) — successful pages' payload and artifacts are already written, and an all-failed run writes nothing. Since #107/#109, `regression` and `design-qa` fail loudly (non-zero exit) when they cannot run — a missing `--input` directory, an unreachable `--url`, or a missing explicit `--penpot`/`--designMd` file — instead of silently reporting success; an existing-but-empty input dir and an omitted `--designMd` (no DESIGN.md candidate → drift check skipped) remain genuine clean results, so CI can no longer get a false green or false-clean audit from a check that never ran.

## Where to read, by concern

| Concern                                                                             | Wiki page                       | Source                                                                                                                |
| ----------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Core engine, provider tile math, diff detection, image optimization, DOM capture    | [architecture](architecture.md) | `src/core/`                                                                                                           |
| Design-QA linter (26 rules, AI-slop detection), DESIGN.md/Penpot/DTCG token diffing | [architecture](architecture.md) | `src/core/heuristic-linter.ts`, `src/core/design-md-parser.ts`, `src/core/penpot-parser.ts`                           |
| CLI commands, Playwright reporter, test fixture, data flow and invariants           | [architecture](architecture.md) | `src/cli/`, `src/reporter/`                                                                                           |
| Docs site, TokenCalculator, BenchmarkExplorer, bundled agent skills                 | [operations](operations.md)     | `web/`, `skills/`                                                                                                     |
| Tests, benchmark harness, precommit gate, worktree pre-start, build entries         | [operations](operations.md)     | `tests/`, `benchmark/`, `vitest.config.ts`, `tsup.config.ts`, `.zerofactory/precommit.sh`, `.zerofactory/prestart.sh` |

## Conventions agents should know

- Public API = everything exported from `src/index.ts` (15 modules). Keep provider tile/token math in `src/core/provider-math.ts` (dependency-free, shared with the docs-site calculator) — never duplicate it.
- Provider defaults differ per command: `regression`/`design-qa` default to `openai`; `optimize`/`estimate` default to `anthropic`. Don't "unify" without checking intent.
- The Zero-Token Law: passing tests and clean audits must produce zero work/tokens — reporter and CLI short-circuit before any image processing.
- `web/` is a private sub-package excluded from the root Prettier scope and vitest gate; verify web changes with its own `npm --prefix web` scripts.
- `.github/` is in Prettier scope — a repo-wide `prettier --write` can reformat issue templates; keep that out of task diffs.
- Skill `output.schema.json` files are generated by `src/core/schema-generator.ts` (`writeSkillSchemas`) — regenerate after verdict-schema changes.
