import { describe, it, expect } from 'vitest';
import tsupConfig from '../../tsup.config.js';
import * as reporterBarrel from '../../src/reporter/index.js';
import * as rootEntry from '../../src/index.js';
import { ZeroVisualReporter } from '../../src/reporter/playwright-reporter.js';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-c0ad0846.
//
// Every documented integration path (README.md, getting-started.md,
// configuration.md, with-impeccable.md) tells users to write
// `reporter: [['zerovisual/reporter', {...}]]`. Playwright resolves that
// specifier through Node module resolution from the consumer's configDir, and
// the package is ESM-only ("type": "module"), so the exports map is strictly
// enforced: with no "./reporter" key the consumer run dies with
// ERR_PACKAGE_PATH_NOT_EXPORTED before ZeroVisual produces any value.
//
// dist/ is gitignored and the .zerofactory/precommit.sh gate runs no tsup
// build, so this guard pins the *declarations* that produce the subpath
// (exports map + tsup entry + barrel module shape) rather than dist artifacts.

type ExportCondition = { types?: string; import?: string; default?: string };

describe('zerovisual/reporter subpath export (Playwright reporter integration)', () => {
  const pkg = JSON.parse(readRepoFile('package.json')) as {
    exports: Record<string, ExportCondition | string>;
  };

  it('declares a ./reporter subpath in the exports map', () => {
    expect(
      pkg.exports['./reporter'],
      [
        'package.json exports must declare "./reporter".',
        'The package is ESM-only, so an undocumented/undeclared subpath makes the',
        "documented `reporter: [['zerovisual/reporter', {...}]]` config fail with",
        'ERR_PACKAGE_PATH_NOT_EXPORTED.'
      ].join(' ')
    ).toBeDefined();
  });

  it('points ./reporter at built reporter types and ESM entry', () => {
    const sub = pkg.exports['./reporter'] as ExportCondition;
    expect(typeof sub).toBe('object');
    expect(sub.types).toBe('./dist/reporter/index.d.ts');
    expect(sub.import).toBe('./dist/reporter/index.js');
    // "default" keeps CJS-style / bundler resolvers working alongside "import".
    expect(sub.default).toBe('./dist/reporter/index.js');
  });

  it('keeps the root and package.json subpaths intact', () => {
    expect(pkg.exports['.']).toMatchObject({ types: './dist/index.d.ts' });
    expect(pkg.exports['./package.json']).toBe('./package.json');
  });

  it('builds the reporter barrel as a dts-emitting ESM entry', () => {
    const entries = (tsupConfig as Array<{ entry: Record<string, string>; format: string[]; dts: boolean }>).flatMap(
      c => Object.entries(c.entry)
    );
    const reporterEntry = entries.find(([key]) => key === 'reporter/index');

    expect(
      reporterEntry,
      'tsup must emit dist/reporter/index.js + .d.ts for the ./reporter exports target'
    ).toBeDefined();
    expect(reporterEntry![1]).toBe('src/reporter/index.ts');

    const reporterConfig = (
      tsupConfig as Array<{ entry: Record<string, string>; format: string[]; dts: boolean }>
    ).find(c => 'reporter/index' in c.entry)!;
    expect(reporterConfig.format).toContain('esm');
    // The exports map advertises ./dist/reporter/index.d.ts — dts must be on.
    expect(reporterConfig.dts).toBe(true);
  });

  it('exports ZeroVisualReporter as both default and named export', () => {
    // Playwright consumes the reporter module's *default* export; a named-only
    // export fails with "file must export a single class".
    expect(typeof reporterBarrel.default).toBe('function');
    expect(reporterBarrel.default).toBe(ZeroVisualReporter);
    expect(reporterBarrel.ZeroVisualReporter).toBe(ZeroVisualReporter);
    expect((reporterBarrel.default as unknown as { name: string }).name).toBe('ZeroVisualReporter');
  });

  it('leaves the root entry public API unchanged', () => {
    // Root entry stays the published API surface (quickstart convention).
    expect(rootEntry.ZeroVisualReporter).toBe(ZeroVisualReporter);
    for (const name of [
      'ZeroVisualConfigSchema',
      'test',
      'runDesignQaCommand',
      'runOptimizeCommand',
      'runEstimateCommand'
    ]) {
      expect(rootEntry, `root entry must still export ${name}`).toHaveProperty(name);
    }
  });
});
