---
title: Getting Started
description: Quickstart guide to install and configure ZeroVisual in your Playwright test suite, CLI, or AI coding IDE.
sidebar:
  order: 1
---

## Installation & Integration Matrix

ZeroVisual supports two seamless integration paths depending on your workflow:

| Workflow | Use Case | 1-Command Installation | Dependencies Required |
| :--- | :--- | :--- | :--- |
| **🤖 AI Agent Mode** *(Zero Install)* | Cursor, Claude Code, Windsurf, Antigravity | `npx skills add hotcode-dev/zerovisual` | **None** (runs on-demand via bundled skill scripts + `npx`) |
| **🧪 Playwright & CI Mode** *(Project DevDep)* | Visual regression suites, CI/CD runners, local scripts | `npm install -D zerovisual @playwright/test sharp` | Node.js `>=20.0.0`, `@playwright/test` |

---

## 1. 1-Command Agent Install (`npx skills add`)

Equip your AI coding agent (Cursor, Claude Code, Windsurf, Antigravity) with ZeroVisual's isolated domain skills and bundled execution scripts—no MCP server setup or `package.json` edits required:

```bash
# 1-command install for all ZeroVisual Agent Skills + Scripts:
npx skills add hotcode-dev/zerovisual

# Or install individual skills as needed:
npx skills add hotcode-dev/zerovisual/skills/zerovisual-optimize
npx skills add hotcode-dev/zerovisual/skills/zerovisual-design-qa
npx skills add hotcode-dev/zerovisual/skills/zerovisual-regression
```

- **`skills/zerovisual-optimize`** (`scripts/optimize.mjs`): Teaches agents how and when to optimize user screenshots and UI images to eliminate Vision LLM token waste and network payload latency.
- **`skills/zerovisual-design-qa`** (`scripts/design-qa.mjs`): Teaches agents objective UI/UX mentoring guidelines (8pt spatial grid rhythm, WCAG 2.1 contrast math, 44x44px touch targets, **rendered AI-slop detection**, `DESIGN.md` token drift, clustered 1-tile `.webp` violation crops, and automatic `/impeccable` command routing).
- **`skills/zerovisual-regression`** (`scripts/regression.mjs`): Teaches agents strict code-to-code visual regression forensics (filtering font anti-aliasing noise, cross-viewport correlation, semantic AOM validation).

---

## 2. Playwright Custom Reporter & Real Context Fixture

For automated test suites and CI/CD pipelines, install the project devDependencies:

```bash
npm install -D zerovisual @playwright/test sharp
```

Or using pnpm / yarn:

```bash
pnpm add -D zerovisual @playwright/test sharp
# or
yarn add -D zerovisual @playwright/test sharp
```

### A. Register the Reporter in `playwright.config.ts`

Passing tests execute at standard speed with **zero AI token cost**; only failing visual assertions trigger the pre-processor:

```typescript
// playwright.config.ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  projects: [
    { name: 'Desktop Chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'Mobile Safari', use: { ...devices['iPhone 14'] } },
  ],
  reporter: [
    ['list'],
    ['zerovisual/reporter', {
      targetProvider: 'anthropic', // 'openai' | 'anthropic' | 'gemini' | 'local' | 'qwen' | 'gemma' | 'llama' | 'mistral' | 'deepseek'
      padding: 32,                 // Context pixels around diff bounding box
      outputDir: './test-results'  // Output folder for triage-ready.json
    }]
  ],
});
```

### B. Use the ZeroVisual Real Context Fixture

To capture authentic Accessibility Object Model (`ariaSnapshot`) and real computed styles during visual test execution, import `test` from `zerovisual`:

```typescript
// tests/visual/homepage.spec.ts
import { test, expect } from 'zerovisual';

test('homepage visual regression with authentic AOM context', async ({ page }) => {
  await page.goto('http://localhost:3000');
  await expect(page).toHaveScreenshot('homepage.png');
});
```

The auto-fixture automatically detects test failure while the browser page is still open, extracts the live DOM subtree and computed CSS, and attaches `zerovisual-context.json` so your AI agent receives authentic semantic context rather than placeholders!

When a visual test fails, ZeroVisual generates:
`./test-results/triage-ready.json`.

### C. Use an existing remote Chromium browser

If your CI uses a remote Chromium browser, extend ZeroVisual's `test` rather
than Playwright's original `test` so the automatic context fixture stays active.
For example, use a CDP endpoint from a dedicated test browser (see
[Cloudbrowser's connection guide](https://cloudbrowser.tv/docs/connections)
for one tested provider).

```typescript
import { chromium } from '@playwright/test';
import { test as base, expect } from 'zerovisual';

const test = base.extend({
  browser: [async ({}, use) => {
    const endpoint = process.env.CDP_URL;
    if (!endpoint) throw new Error('Set CDP_URL for the test browser');
    const browser = await chromium.connectOverCDP(endpoint);
    try {
      await use(browser);
    } finally {
      await browser.close();
    }
  }, { scope: 'worker' }],
});

test('visual regression', async ({ page }) => {
  await page.setContent('<main><h1>Example</h1><button>Preview</button></main>');
  await expect(page).toHaveScreenshot('example.png');
});
```

Keep the existing reporter configuration from section A; use the same browser
environment and viewport for both baseline and comparison. This example uses
Playwright's normal per-test context and avoids accessing a remote host's
localhost. Keep the endpoint private, and stop or release the remote browser
through its provider after the test run. The reporter export and asynchronous
failure collection fixes must be present in your installed ZeroVisual version.

---

## 3. Standalone CLI Usage

ZeroVisual ships with an executable binary `zerovisual` powered by `citty`.

### A. Optimize Screenshots & UI Images (`zerovisual optimize` / `zerovisual-optimize`)
Pre-process Retina screenshots (`Cmd + Shift + 4`) or folders of UI images to match the exact patch grids of your target Vision LLM:

```bash
# Optimize a single UI screenshot for Anthropic (504x504):
npx zerovisual optimize ./screenshot.png --provider anthropic

# Or use the direct alias:
npx zerovisual-optimize ./bug-report.png --provider openai

# Batch optimize a directory of UI screenshots:
npx zerovisual optimize ./screenshots-dir --provider gemini --lowTokenMode
```

### B. Audit Live Web UI & Eliminate Rendered AI Slop (`zerovisual design-qa`)
Run an automated design and rendered anti-slop audit against your local dev server (auto-discovers `DESIGN.md` and `.impeccable/config.json` in your workspace, and emits both a 1-tile viewport overview and up to 4 clustered 1-tile `.webp` violation crops per viewport):

```bash
# Standalone engineer design heuristic + rendered anti-slop audit
npx zerovisual design-qa \
  --url http://localhost:3000 \
  --provider anthropic \
  --json

# Specify an explicit DESIGN.md file and custom max violation crops
npx zerovisual design-qa \
  --url http://localhost:3000 \
  --designMd ./DESIGN.md \
  --maxCrops 4 \
  --provider anthropic

# Audit against an open-source Penpot design export
npx zerovisual design-qa \
  --url http://localhost:3000/checkout \
  --penpot ./designs/checkout.svg \
  --provider gemini \
  --lowTokenMode
```

### C. Triage Existing Visual Failures in CI (`zerovisual regression`)
Process an existing directory of Playwright test artifacts in CI/CD:

```bash
npx zerovisual regression \
  --input ./test-results \
  --provider anthropic \
  --output ./test-results/triage-ready.json
```
