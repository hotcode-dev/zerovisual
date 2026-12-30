---
okf_version: '0.2'
---

# Files

- [Core Architecture](architecture.md) - ZeroVisual core architecture: the deterministic zero-LLM pipeline — provider tile math, diff detection, image optimization, DOM context extraction, the 26-rule heuristic linter, design-token diffing, site-wide --crawl page discovery, cross-run --compare baseline tracking, and the CLI/Playwright surfaces.
- [Testing, Benchmarking, Docs Site & Skills](operations.md) - Operational surface of ZeroVisual: tsup build entries, the precommit gate, the worktree pre-start script, the Vitest suite and shared test helpers, the token-benchmark harness, the Astro docs site, bundled agent skills, and CI/release automation.
- [Quickstart & Task Routing](quickstart.md) - ZeroVisual quickstart: install/build/test commands, the CLI surface with per-command provider defaults, where to read by concern, and the conventions agents must follow.

# Directories

- [architecture](architecture/)
- [operations](operations/)
