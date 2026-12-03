import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-1d31da06 (Ponytail Rung 2):
// The live-website URL for real benchmark cases was duplicated between
// generate-dataset.ts (BenchmarkCaseConfig.url) and a hardcoded keyword
// heuristic in BenchmarkExplorer.astro (getDomainForCase). The URL now
// flows: generate-dataset.ts → metadata.json → export-web-data.ts →
// benchmark-sessions.json → BenchmarkExplorer.astro (item.url ?? fallback).
// These tests pin every stage of that chain so the hardcoded map cannot
// silently reappear or the url field get dropped.

// ── Stage 1: generate-dataset.ts writes url into metadata.json ──

describe('generate-dataset.ts metadata includes url', () => {
  const source = readRepoFile('benchmark/generate-dataset.ts');

  it('includes url: c.url in the metadata object', () => {
    // The metadata object literal should carry the url field from the case config.
    const metadataBlock = source.slice(source.indexOf('const metadata = {'), source.indexOf('JSON.stringify(metadata'));
    expect(metadataBlock, 'metadata object must include url: c.url').toContain('url: c.url');
  });

  it('BenchmarkCaseConfig declares url as optional string', () => {
    const ifaceBlock = source.slice(source.indexOf('interface BenchmarkCaseConfig'), source.indexOf('async function'));
    expect(ifaceBlock).toContain('url?: string');
  });
});

// ── Stage 2: testdata metadata.json files carry correct url values ──

const REAL_CASES: Record<string, string> = {
  '07-real-wikipedia-desktop': 'https://www.wikipedia.org/',
  '08-real-wikipedia-mobile': 'https://www.wikipedia.org/',
  '09-real-hackernews-desktop': 'https://news.ycombinator.com/',
  '10-real-github-pricing-desktop': 'https://github.com/pricing',
  '11-real-mdn-search-mobile': 'https://developer.mozilla.org/en-US/'
};

const SYNTHETIC_CASES = [
  '01-wikipedia-search-offset',
  '02-github-pr-merge',
  '03-saas-pricing-contrast',
  '04-ecommerce-checkout-collision',
  '05-dashboard-stat-overflow',
  '06-mobile-nav-overflow'
];

function readMetadata(id: string): Record<string, any> {
  const p = fileURLToPath(new URL(`../../benchmark/testdata/${id}/metadata.json`, import.meta.url));
  return JSON.parse(readFileSync(p, 'utf8'));
}

describe('testdata metadata.json url backfill', () => {
  for (const [id, expectedUrl] of Object.entries(REAL_CASES)) {
    it(`${id} carries url = ${expectedUrl}`, () => {
      const meta = readMetadata(id);
      expect(meta.url, `${id} metadata missing url`).toBe(expectedUrl);
    });
  }

  for (const id of SYNTHETIC_CASES) {
    it(`${id} has no url field (synthetic case)`, () => {
      const meta = readMetadata(id);
      expect(meta.url, `${id} should not have a url`).toBeUndefined();
    });
  }
});

// ── Stage 3: export-web-data.ts propagates url through ──

describe('export-web-data.ts propagates url', () => {
  const source = readRepoFile('benchmark/export-web-data.ts');

  it('CaseSessionExport interface declares url as optional', () => {
    const ifaceBlock = source.slice(
      source.indexOf('interface CaseSessionExport'),
      source.indexOf('export async function')
    );
    expect(ifaceBlock).toContain('url?: string;');
  });

  it('exported object includes url: meta.url', () => {
    const exportBlock = source.slice(source.indexOf('exports.push('));
    expect(exportBlock, 'export object must include url: meta.url').toContain('url: meta.url');
  });
});

// ── Stage 4: benchmark-sessions.json carries url for real cases ──

describe('benchmark-sessions.json url field', () => {
  const data: Array<Record<string, any>> = JSON.parse(readRepoFile('web/src/data/benchmark-sessions.json'));

  const byId = new Map(data.map(e => [e.id, e]));

  for (const [id, expectedUrl] of Object.entries(REAL_CASES)) {
    it(`${id} has url = ${expectedUrl}`, () => {
      const entry = byId.get(id);
      expect(entry, `entry for ${id} not found`).toBeDefined();
      expect(entry!.url).toBe(expectedUrl);
    });
  }

  for (const id of SYNTHETIC_CASES) {
    it(`${id} has no url field`, () => {
      const entry = byId.get(id);
      expect(entry, `entry for ${id} not found`).toBeDefined();
      expect(entry!.url, `${id} should not have url`).toBeUndefined();
    });
  }
});

// ── Stage 5: BenchmarkExplorer.astro uses item.url, not getDomainForCase ──

describe('BenchmarkExplorer.astro url rendering', () => {
  const astro = readRepoFile('web/src/components/BenchmarkExplorer.astro');

  it('getDomainForCase is completely removed', () => {
    expect(astro, 'getDomainForCase should be deleted').not.toContain('getDomainForCase');
  });

  it('browserUrlText renders item.url with generic fallback', () => {
    expect(astro).toContain("item.url ?? 'https://app.example.com/'");
  });

  it('no fabricated example.com keyword heuristics remain', () => {
    expect(astro).not.toContain('cloud-saas.example.com');
    expect(astro).not.toContain('store.example.com/cart');
    expect(astro).not.toContain('analytics.internal/dashboard');
  });
});
