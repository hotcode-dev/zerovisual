import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { cliVersion } from '../../src/cli/version.js';

// Guard for zf-hdz-403ede02: `zerovisual --version`/`--help` printed a
// hardcoded '0.2.0' literal while package.json was 0.2.1, and the automated
// release workflow (build-before-bump: release.yml runs prepublishOnly, THEN
// `npm version`) re-drifts any literal on every release. The CLI now derives
// its version from package.json at runtime (src/cli/version.ts); these tests
// keep that structure from regressing.
//
// What each case actually catches (spec audit M1):
// - Case 1 is a BROKEN-READ / WRONG-FILE detector, NOT a bump-drift detector:
//   both sides resolve the same <root>/package.json in the happy path, so an
//   `npm version` bump moves both together and the test keeps passing (the
//   desired outcome). What it catches is a read that throws or resolves a
//   different file — e.g. a path-depth change surfacing as MODULE_NOT_FOUND,
//   or a redirected/shadowed package.json.
// - The real anti-re-hardcoding protection is cases 2-4: source guards that
//   fail if a semver literal creeps back into index.ts or version.ts, or if
//   the meta.version wiring is unwired.
// - Case 5 pins the tsup CLI entry so the dist-side `../../package.json`
//   depth assumption (audit N1) cannot silently change: precommit runs no
//   build, and the release workflow never executes the built CLI.

const SEMVER_LITERAL = /\d+\.\d+\.\d+/;

describe('CLI version is derived from package.json at runtime', () => {
  it('cliVersion matches package.json (broken-read/wrong-file detector, not a bump-drift detector)', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as { version: string };
    expect(cliVersion).toBe(pkg.version);
  });

  it('src/cli/index.ts contains no hardcoded semver literal (anti-re-hardcoding guard)', () => {
    const src = readRepoFile('src/cli/index.ts');
    expect(src).not.toMatch(SEMVER_LITERAL);
  });

  it('src/cli/version.ts contains no hardcoded semver literal (anti-re-hardcoding guard)', () => {
    const src = readRepoFile('src/cli/version.ts');
    expect(src).not.toMatch(SEMVER_LITERAL);
  });

  it('src/cli/index.ts wires cliVersion into meta.version from ./version.js', () => {
    const src = readRepoFile('src/cli/index.ts');
    expect(src).toMatch(/import\s*\{\s*cliVersion\s*\}\s*from\s*'\.\/version\.js'/);
    expect(src).toMatch(/version:\s*cliVersion\b/);
  });

  it('tsup pins the CLI entry at cli/index -> src/cli/index.ts (dist depth assumption)', () => {
    // dist/cli/index.js reads ../../package.json at runtime; this entry
    // mapping is what keeps that two-level depth true for the built binary.
    const cfg = readRepoFile('tsup.config.ts');
    expect(cfg).toMatch(/'cli\/index':\s*'src\/cli\/index\.ts'/);
  });
});
