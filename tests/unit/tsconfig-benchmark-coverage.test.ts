import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Regression guard for zf-hdz-c19fc4a8.
//
// `npm run typecheck` (tsc --noEmit, run by the .zerofactory/precommit.sh gate)
// must cover the benchmark/ tooling (~2.2k LOC executed via `npx tsx`, which
// strips types without checking them). This test pins:
//   1. tsconfig.json `include` contains the narrow `benchmark/**/*.ts` pattern.
//   2. No broad `benchmark/**/*`-style glob is present (would pull in
//      testdata/*.json given resolveJsonModule: true, and any future non-TS
//      files into the typecheck program).
//   3. Every TypeScript file under benchmark/ exists on disk, so the glob
//      actually covers the tooling files the task names.
//   4. `web/` stays out of the root typecheck program (separate Astro
//      subpackage with its own tsconfig; root-only install has no web deps).

describe('tsconfig typecheck coverage of benchmark/ (gate-only change)', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json')) as {
    include: string[];
    exclude?: string[];
  };

  it('includes the narrow benchmark/**/*.ts pattern', () => {
    expect(tsconfig.include).toContain('benchmark/**/*.ts');
  });

  it('keeps the original src and tests coverage intact', () => {
    expect(tsconfig.include).toContain('src/**/*');
    expect(tsconfig.include).toContain('tests/**/*');
  });

  it('does not use broad globs that would pull testdata/*.json or non-TS files', () => {
    const benchmarkIncludes = tsconfig.include.filter(p => p.startsWith('benchmark'));
    for (const pattern of benchmarkIncludes) {
      expect(
        pattern,
        [
          'benchmark includes must stay narrowly scoped to .ts files.',
          'A broad glob like "benchmark/**/*" would match benchmark/testdata/*.json',
          '(resolveJsonModule is on) and any future non-TS assets in the typecheck program.'
        ].join(' ')
      ).toBe('benchmark/**/*.ts');
    }
    expect(tsconfig.exclude ?? []).not.toContain('benchmark');
  });

  it('covers all six benchmark tooling files that exist on disk', () => {
    const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
    const benchmarkDir = join(repoRoot, 'benchmark');
    const expectedFiles = [
      'runner.ts',
      'generate-dataset.ts',
      'export-web-data.ts',
      'report.ts',
      'provider.ts',
      'types.ts'
    ];
    for (const file of expectedFiles) {
      expect(existsSync(join(benchmarkDir, file)), `missing benchmark/${file} — add it to the expected list`).toBe(
        true
      );
    }
    // No stray .ts files outside the known set: if one appears, a reviewer
    // should consciously decide whether the glob still covers the intent.
    const onDisk = readdirSync(benchmarkDir).filter(f => f.endsWith('.ts'));
    for (const file of onDisk) {
      expect(expectedFiles, `unexpected benchmark file ${file} — update the guard list`).toContain(file);
    }
  });

  it('leaves web/ out of the root typecheck program', () => {
    expect(tsconfig.include).not.toContain('web/**/*');
    expect(tsconfig.include).not.toContain('web/**/*.ts');
  });
});
