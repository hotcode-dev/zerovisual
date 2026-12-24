import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { PROVIDER_SPECS, estimateVisionTokens } from '../../src/core/provider-math.js';
import type { TargetProvider } from '../../src/core/schema.js';

// Drift guard for zf-hdz-e36b6414 (Ponytail Rung 1):
// The README "Model Vision Grid Reference" table only listed 6 of the 9
// providers that src/core/provider-math.ts PROVIDER_SPECS defines — llama,
// mistral, and deepseek had no tile-dimension or token-cost row, so engineers
// picking a `targetProvider` had to dig into the docs site or the source to
// find their provider's numbers. This test derives every expectation from
// PROVIDER_SPECS at runtime (no hardcoded provider lists or token numbers) and
// asserts the README table states each provider's row, tile dimensions, and
// (for single-tile providers) token cost, so a future provider addition cannot
// silently skip the table again.
//
// The guard slices the "Model Vision Grid Reference" section only — a
// whole-file includes() would false-pass because the Key Features bullets near
// the top of the README also name llama/mistral/deepseek (with unspaced dims).

/**
 * Lines of the "Model Vision Grid Reference" section: from its heading until the
 * next `---` rule. Returns null when the heading is absent (the guard reports
 * that as a violation rather than throwing, so a deleted section fails loudly).
 */
function gridSectionLines(source: string): string[] | null {
  const lines = source.split('\n');
  const start = lines.findIndex(line => /^##\s.*Model Vision Grid Reference/.test(line));
  if (start === -1) return null;
  const section: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') break; // horizontal rule ends the section
    section.push(lines[i]);
  }
  return section;
}

/**
 * Parse the section's markdown table into cell arrays. Rows are split on `|`;
 * the leading/trailing empty cells are dropped. The `| :--- |` separator row
 * (only whitespace/pipe/colon/dash) is filtered out; the header row is kept but
 * never matches a backtick-quoted provider key, so callers are unaffected.
 */
function tableRows(lines: string[]): string[][] {
  return lines
    .filter(line => line.trimStart().startsWith('|'))
    .filter(line => !/^[\s|:-]+$/.test(line))
    .map(line =>
      line
        .split('|')
        .slice(1, -1)
        .map(cell => cell.trim())
    );
}

/** True when a row's first cell names `key` as a backtick-quoted provider token. */
const rowNamesProvider = (row: string[], key: string): boolean => row[0].includes(`\`${key}\``);

/**
 * Scan README text for Model-Vision-Grid-Reference drift against PROVIDER_SPECS.
 * Returns one message per violation; an empty array means the table is consistent.
 */
export function findProviderGridViolations(readmeText: string): string[] {
  const section = gridSectionLines(readmeText);
  if (section === null) {
    return ['README.md is missing the "Model Vision Grid Reference" section'];
  }
  const rows = tableRows(section);
  const violations: string[] = [];

  // 1. Coverage — every PROVIDER_SPECS provider has a row.
  for (const key of Object.keys(PROVIDER_SPECS)) {
    if (!rows.some(row => rowNamesProvider(row, key))) {
      violations.push(`missing row for provider \`${key}\``);
    }
  }

  // 2. Dimensions — each provider's tileWidth × tileHeight is stated in its row.
  for (const [key, spec] of Object.entries(PROVIDER_SPECS)) {
    const dims = `${spec.tileWidth} × ${spec.tileHeight} px`;
    const owned = rows.filter(row => rowNamesProvider(row, key));
    if (!owned.some(row => row[1].includes(dims))) {
      violations.push(`\`${key}\` row does not state tile dimensions ${dims}`);
    }
  }

  // 3. Single-tile token cost — for providers whose whole tile is one patch with
  //    no base/low-token offset (the derived set is exactly {llama, deepseek}),
  //    the row must state estimateVisionTokens(tileWidth, tileHeight, provider).
  for (const [key, spec] of Object.entries(PROVIDER_SPECS)) {
    const singleTile = spec.patchSize === spec.tileWidth && spec.lowTokenTileWidth == null && spec.baseTokens == null;
    if (!singleTile) continue;
    const expected = estimateVisionTokens(spec.tileWidth, spec.tileHeight, key as TargetProvider);
    const owned = rows.filter(row => rowNamesProvider(row, key));
    if (!owned.some(row => row[3].includes(String(expected)))) {
      violations.push(`\`${key}\` row does not state single-tile token cost ${expected}`);
    }
  }

  // 4. Mistral's continuous patch grid is spelled `16 × 16 px`. This is an
  //    exact-text guard on purpose: a format-derived check cannot span every
  //    patch-grid provider because anthropic/qwen/local spell patches unspaced
  //    (`28×28 px`), so only this row's spaced spelling is pinned here.
  const patch = PROVIDER_SPECS.mistral.patchSize;
  const mistral = rows.filter(row => rowNamesProvider(row, 'mistral'));
  if (!mistral.some(row => row[2].includes(`${patch} × ${patch} px`))) {
    violations.push(`\`mistral\` row does not state the \`${patch} × ${patch} px\` patch grid`);
  }

  return violations;
}

describe('README Model Vision Grid Reference table matches PROVIDER_SPECS', () => {
  it('ships no drift against the real README', () => {
    expect(findProviderGridViolations(readRepoFile('README.md'))).toEqual([]);
  });

  it('covers all 9 providers defined in PROVIDER_SPECS', () => {
    const rows = tableRows(gridSectionLines(readRepoFile('README.md')) ?? []);
    for (const key of Object.keys(PROVIDER_SPECS)) {
      expect(
        rows.some(row => rowNamesProvider(row, key)),
        `no row for \`${key}\``
      ).toBe(true);
    }
  });
});

describe('negative controls — the guard fails when the table drifts', () => {
  const real = readRepoFile('README.md');
  const hasViolation = (violations: string[], fragment: string): boolean =>
    violations.some(violation => violation.includes(fragment));

  it('flags a provider row that is deleted (the historical drift)', () => {
    const drifted = real.replace(/^\| `llama`[^\n]*\n/m, '');
    expect(hasViolation(findProviderGridViolations(drifted), 'missing row for provider `llama`')).toBe(true);
  });

  it('flags a provider whose tile dimensions are wrong', () => {
    const drifted = real.replace('`560 × 560 px`', '`999 × 999 px`');
    expect(hasViolation(findProviderGridViolations(drifted), 'does not state tile dimensions 560 × 560 px')).toBe(true);
  });

  it('flags a provider whose single-tile token cost is wrong', () => {
    // Scope to the llama row: "~324 tokens" also appears in an earlier benchmark
    // table, so an unscoped replace would mutate the wrong line.
    const drifted = real.replace(/(\| `llama`[^\n]*?)~324 tokens/, '$1~999 tokens');
    expect(hasViolation(findProviderGridViolations(drifted), 'does not state single-tile token cost 324')).toBe(true);
  });

  it('flags the mistral row when its `16 × 16 px` patch spelling is lost', () => {
    const drifted = real.replace('`16 × 16 px`', '`32 × 32 px`');
    expect(hasViolation(findProviderGridViolations(drifted), 'does not state the `16 × 16 px` patch grid')).toBe(true);
  });

  it('does not false-pass off the Key Features bullets alone', () => {
    // Strip the whole grid section but keep the rest of the README (which still
    // names llama/mistral/deepseek in the Key Features bullets). A whole-file
    // scan would pass; the section slice must report every provider missing.
    const stripped = real.replace(/##\s[^\n]*Model Vision Grid Reference[\s\S]*?(?=\n---\n)/, '');
    const violations = findProviderGridViolations(stripped);
    expect(violations.length).toBeGreaterThan(0);
  });
});
