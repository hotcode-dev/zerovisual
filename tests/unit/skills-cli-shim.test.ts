import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { makeTmpDir, cleanupTmpDirs } from '../helpers/tmp-dir.js';
import { resolveLocalCli } from '../../skills/_shared/cli.mjs';

// Regression guard for zf-hdz-bbb0ac8b (Ponytail Rung 2/6): the three Agent
// Skill entrypoints triplicated a ~28-line CLI resolver/shim. It is now deduped
// into skills/_shared/cli.mjs; each entrypoint is a thin wrapper that imports
// runZerovisualCli and passes its subcommand + forwarded args.
//
// This suite pins two things:
//   1. The resolution ORDER/behavior of the shared resolver (behavioral, via a
//      real import of the module and a controllable baseDir/cwd).
//   2. The dedup itself (source guards) so a future "inline the resolver back /
//      drop the estimate-optimize mapping / change the npx fallback" edit cannot
//      silently regress the shipped skill entrypoints under Auto-Merge.

const SHARED = 'skills/_shared/cli.mjs';
const DESIGN_QA = 'skills/zerovisual-design-qa/scripts/design-qa.mjs';
const OPTIMIZE = 'skills/zerovisual-optimize/scripts/optimize.mjs';
const REGRESSION = 'skills/zerovisual-regression/scripts/regression.mjs';
const WRAPPERS = [DESIGN_QA, OPTIMIZE, REGRESSION];

afterAll(cleanupTmpDirs);

// A layout where candidate 1 (base-dir relative) lands under tmp/dist,
// candidate 2 under tmp/cwd/dist, and candidate 3 under tmp/cwd/node_modules.
// All three are distinct, controllable, and independent of the real repo dist.
function layout() {
  const tmp = makeTmpDir('zvc-shim');
  const baseDir = path.join(tmp, 'x', 'y');
  const cwd = path.join(tmp, 'cwd');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const c1 = path.resolve(baseDir, '../../dist/cli/index.js');
  const c2 = path.resolve(cwd, 'dist/cli/index.js');
  const c3 = path.resolve(cwd, 'node_modules/zerovisual/dist/cli/index.js');
  const touch = (p: string): void => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
  };
  return { baseDir, cwd, c1, c2, c3, touch };
}

describe('resolveLocalCli — resolution order', () => {
  it('returns null when no candidate path exists', () => {
    const { baseDir, cwd } = layout();
    expect(resolveLocalCli(cwd, baseDir)).toBeNull();
  });

  it('returns the base-dir (repo-root) candidate when it exists alone', () => {
    const { baseDir, cwd, c1, touch } = layout();
    touch(c1);
    expect(resolveLocalCli(cwd, baseDir)).toBe(c1);
  });

  it('returns the cwd candidate when only it exists', () => {
    const { baseDir, cwd, c2, touch } = layout();
    touch(c2);
    expect(resolveLocalCli(cwd, baseDir)).toBe(c2);
  });

  it('returns the npm-installed candidate when only it exists', () => {
    const { baseDir, cwd, c3, touch } = layout();
    touch(c3);
    expect(resolveLocalCli(cwd, baseDir)).toBe(c3);
  });

  it('prefers base-dir dist over cwd dist and npm-installed dist', () => {
    const { baseDir, cwd, c1, c2, c3, touch } = layout();
    touch(c1);
    touch(c2);
    touch(c3);
    expect(resolveLocalCli(cwd, baseDir)).toBe(c1);
  });

  it('prefers cwd dist over npm-installed dist when the repo-root dist is absent', () => {
    const { baseDir, cwd, c2, c3, touch } = layout();
    touch(c2);
    touch(c3);
    expect(resolveLocalCli(cwd, baseDir)).toBe(c2);
  });

  it('prefers base-dir dist over npm-installed dist when the cwd dist is absent', () => {
    const { baseDir, cwd, c1, c3, touch } = layout();
    touch(c1);
    touch(c3);
    expect(resolveLocalCli(cwd, baseDir)).toBe(c1);
  });
});

describe('dedup source guards — resolver lives exactly once in _shared/cli.mjs', () => {
  it('shared module owns the spawn/local + npx fallback logic', () => {
    const shared = readRepoFile(SHARED);
    expect(shared).toContain('spawnSync(process.execPath');
    expect(shared).toContain("stdio: 'inherit'");
    expect(shared).toMatch(/candidatePaths/);
    expect(shared).toMatch(/'--yes',\s*'zerovisual'/);
    expect(shared).toMatch(/process\.platform === 'win32' \? 'npx\.cmd' : 'npx'/);
    // All three candidate targets must be present, unchanged.
    expect(shared).toMatch(/path\.resolve\(baseDir, '\.\.\/\.\.\/dist\/cli\/index\.js'\)/);
    expect(shared).toMatch(/path\.resolve\(cwd, 'dist\/cli\/index\.js'\)/);
    expect(shared).toMatch(/path\.resolve\(cwd, 'node_modules\/zerovisual\/dist\/cli\/index\.js'\)/);
  });

  it('each wrapper is a thin import shim with no re-implemented resolver logic', () => {
    for (const rel of WRAPPERS) {
      const src = readRepoFile(rel);
      expect(src, `${rel} should import the shared resolver`).toMatch(/from '\.\.\/\.\.\/_shared\/cli\.mjs'/);
      expect(src, `${rel} must not reimplement candidate resolution`).not.toContain('candidatePaths');
      expect(src).not.toContain('spawnSync');
      expect(src).not.toContain('npx');
      expect(src).not.toContain("stdio: 'inherit'");
      expect(src).not.toContain('fs.existsSync');
    }
  });

  it('wrappers pin their exact subcommand to the shared runner', () => {
    expect(readRepoFile(DESIGN_QA)).toMatch(/runZerovisualCli\('design-qa',\s*forwardArgs\)/);
    expect(readRepoFile(REGRESSION)).toMatch(/runZerovisualCli\('regression',\s*forwardArgs\)/);
  });

  it('optimize wrapper preserves the estimate/optimize dual-subcommand behavior', () => {
    const opt = readRepoFile(OPTIMIZE);
    // 'estimate' passes through; anything else defaults to 'optimize'.
    expect(opt).toMatch(/const subcommand = rawArgs\[0\] === 'estimate' \? 'estimate' : 'optimize';/);
    // forward args are stripped only for the two known leading subcommands.
    expect(opt).toMatch(
      /rawArgs\[0\] === 'estimate' \|\| rawArgs\[0\] === 'optimize' \? rawArgs\.slice\(1\) : rawArgs/
    );
    // the resolved subcommand is passed to the shared runner (not hardcoded).
    expect(opt).toMatch(/runZerovisualCli\(subcommand,\s*forwardArgs\)/);
    expect(opt).not.toMatch(/runZerovisualCli\('(optimize|estimate)',/);
  });
});
