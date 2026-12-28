import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { makeTmpDir, cleanupTmpDirs } from '../helpers/tmp-dir.js';

// Regression guards for .zerofactory/prestart.sh (zf-hdz-e1f55172).
//
// The dispatcher contract pins four behaviors that must not drift under
// Auto-Merge:
//   1. Hard gates: missing node/npm or a node major < engines floor (20)
//      exits 78 (EX_CONFIG) so the builder launch is blocked without spending
//      LLM tokens.
//   2. Hydration: node_modules is hydrated by COPYING from the main checkout
//      when package-lock.json sha256 matches -- never a symlink, because
//      .gitignore uses `node_modules/` (directory-only pattern) and a symlink
//      would surface as an untracked file. Fallback: npm ci.
//   3. Baseline: `npm run typecheck` runs as the fast baseline check; a
//      failing baseline exits 1 with the failure tail in stdout.
//   4. Idempotence + git-clean: repeated runs take the cached path and the
//      only artifacts written (node_modules/, .node_modules-lock-hash) are
//      gitignored, so `git status --porcelain` stays empty.
//
// Behavioral tests build throwaway fixture repos under os.tmpdir() (shared
// makeTmpDir helper) and run the REAL script via bash; static source guards
// use readRepoFile per repo convention.

const PRESTART_REL = '.zerofactory/prestart.sh';
const PRESTART_ABS = fileURLToPath(new URL(`../../${PRESTART_REL}`, import.meta.url));
const BASH = resolveBin('bash');

afterAll(cleanupTmpDirs);

/** Resolve an absolute executable path from the parent process PATH. */
function resolveBin(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} not found in PATH`);
}

const sha256 = (content: string): string => crypto.createHash('sha256').update(content).digest('hex');

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/** Run the real prestart script (copied into the fixture) with bash. */
function runPrestart(cwd: string, env: NodeJS.ProcessEnv = {}): { status: number | null; out: string } {
  const result = spawnSync(BASH, [path.join(cwd, PRESTART_REL)], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
  return { status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

/**
 * Minimal fixture repo: package.json whose typecheck script is controllable,
 * a lockfile, gitignore entries mirroring the real repo, and a copy of the
 * real prestart script.
 */
function makeFixture(opts: { typecheckCmd?: string; lockContent?: string } = {}): string {
  const tmp = makeTmpDir('zv-prestart');
  const lockContent = opts.lockContent ?? '{"lockfileVersion":3,"fixture":true}';
  const pkg = {
    name: 'zf-prestart-fixture',
    version: '0.0.0',
    scripts: { typecheck: opts.typecheckCmd ?? 'node -e "process.exit(0)"' }
  };
  write(path.join(tmp, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  write(path.join(tmp, 'package-lock.json'), lockContent);
  write(path.join(tmp, 'tsconfig.json'), '{}');
  write(path.join(tmp, '.gitignore'), 'node_modules/\n.node_modules-lock-hash\n');
  write(path.join(tmp, '.nvmrc'), '22.23.4\n');
  write(path.join(tmp, PRESTART_REL), readRepoFile(PRESTART_REL));
  fs.chmodSync(path.join(tmp, PRESTART_REL), 0o755);
  return tmp;
}

/** Seed a pre-hydrated node_modules + matching marker (cached path). */
function seedCached(tmp: string): void {
  const lockHash = sha256(fs.readFileSync(path.join(tmp, 'package-lock.json'), 'utf8'));
  write(path.join(tmp, 'node_modules', '.keep'), 'fixture');
  write(path.join(tmp, '.node_modules-lock-hash'), lockHash);
}

describe('prestart.sh — static source guards', () => {
  it('exists, is executable, and uses the spec-mandated bash preamble', () => {
    fs.accessSync(PRESTART_ABS, fs.constants.X_OK);
    const src = readRepoFile(PRESTART_REL);
    expect(src.startsWith('#!/usr/bin/env bash')).toBe(true);
    expect(src).toContain('set -uo pipefail');
    expect(src).toContain('ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"');
    expect(src).toContain('cd "$ROOT_DIR"');
  });

  it('hard-blocks (exit 78) when node or npm is missing', () => {
    const src = readRepoFile(PRESTART_REL);
    expect(src).toMatch(/command -v node[\s\S]*?exit 78/);
    expect(src).toMatch(/command -v npm[\s\S]*?exit 78/);
  });

  it('hydrates by copy (cp -a), never by symlink, from the main checkout', () => {
    const src = readRepoFile(PRESTART_REL);
    // cp -a preserves the relative .bin symlinks; a node_modules symlink would
    // break git-clean because .gitignore's `node_modules/` is directory-only.
    expect(src).toContain('cp -a');
    expect(src).not.toMatch(/\bln\s+-/);
    expect(src).toContain('git rev-parse --git-common-dir');
    expect(src).toContain('package-lock.json');
  });

  it('shares the .node_modules-lock-hash marker convention with precommit.sh and stays git-clean', () => {
    const src = readRepoFile(PRESTART_REL);
    expect(src).toContain('.node_modules-lock-hash');
    const gitignore = readRepoFile('.gitignore');
    expect(gitignore).toContain('node_modules/');
    expect(gitignore).toContain('.node_modules-lock-hash');
    // The gate must keep consuming the same marker so it skips npm ci on a
    // prestart-hydrated tree.
    expect(readRepoFile('.zerofactory/precommit.sh')).toContain('.node_modules-lock-hash');
  });

  it('prints the copy-pasteable verification commands without running the suite itself', () => {
    const src = readRepoFile(PRESTART_REL);
    expect(src).toContain('.zerofactory/precommit.sh');
    expect(src).toContain('npm run build');
    expect(src).toContain('vitest run');
    expect(src).toContain('ZEROFACTORY_TASK_ID');
    // The full suite is the gate's job, not prestart's.
    expect(src).not.toMatch(/^\s*npm test\s*$/m);
    expect(src).not.toMatch(/^\s*npx vitest run\s*$/m);
  });
});

describe('prestart.sh — cached path (idempotent, git-clean)', () => {
  it('exits 0 with a cached deps status and a compact context block', () => {
    const tmp = makeFixture();
    seedCached(tmp);
    const run = runPrestart(tmp, { ZEROFACTORY_TASK_ID: 'zf-test-cached', ZEROFACTORY_BOARD_SLUG: 'test-board' });
    expect(run.status).toBe(0);
    expect(run.out).toContain('cached');
    expect(run.out).toContain('zf-test-cached');
    expect(run.out).toContain('test-board');
    expect(run.out).toContain('baseline : PASS');
    expect(run.out.length).toBeLessThan(4000);
  });

  it('is idempotent: a second run stays cached and leaves the marker untouched', () => {
    const tmp = makeFixture();
    seedCached(tmp);
    const marker = path.join(tmp, '.node_modules-lock-hash');
    const before = fs.readFileSync(marker, 'utf8');
    const first = runPrestart(tmp);
    const second = runPrestart(tmp);
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(second.out).toContain('cached');
    expect(fs.readFileSync(marker, 'utf8')).toBe(before);
  });
});

describe('prestart.sh — copy-from-main hydration (git worktree)', () => {
  it('copies node_modules from the main checkout, writes the marker, and stays git-clean', () => {
    const main = makeFixture();
    // Give the main checkout a hydrated node_modules and commit everything
    // (the prestart script must arrive in worktrees via the checkout).
    write(path.join(main, 'node_modules', '.keep'), 'main-fixture');
    execFileSync('git', ['init', '-q'], { cwd: main });
    execFileSync('git', ['-c', 'user.name=zf-test', '-c', 'user.email=zf@test', 'add', '-A'], { cwd: main });
    execFileSync('git', ['-c', 'user.name=zf-test', '-c', 'user.email=zf@test', 'commit', '-qm', 'init'], {
      cwd: main
    });

    const wt = makeTmpDir('zv-prestart-wt');
    fs.rmdirSync(wt); // git worktree add requires the path to not exist
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'zf-prestart-wt', wt], { cwd: main });

    // The fresh worktree has no node_modules (gitignored in main).
    expect(fs.existsSync(path.join(wt, 'node_modules'))).toBe(false);

    const run = runPrestart(wt, { ZEROFACTORY_TASK_ID: 'zf-test-copy' });
    expect(run.status).toBe(0);
    expect(run.out).toContain('copied from main checkout');
    expect(run.out).toContain('zf-test-copy');
    expect(fs.existsSync(path.join(wt, 'node_modules', '.keep'))).toBe(true);
    const expectedHash = sha256(fs.readFileSync(path.join(wt, 'package-lock.json'), 'utf8'));
    expect(fs.readFileSync(path.join(wt, '.node_modules-lock-hash'), 'utf8')).toBe(expectedHash);

    // Git-clean: node_modules + marker are gitignored; the script itself is
    // committed, so porcelain must be empty.
    const porcelain = execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' });
    expect(porcelain).toBe('');

    // Second run takes the cached path and stays clean.
    const again = runPrestart(wt);
    expect(again.status).toBe(0);
    expect(again.out).toContain('cached');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt, encoding: 'utf8' })).toBe('');
  });

  it('falls through to npm ci when the worktree lockfile drifted from the main checkout', () => {
    const main = makeFixture();
    write(path.join(main, 'node_modules', '.keep'), 'main-fixture');
    execFileSync('git', ['init', '-q'], { cwd: main });
    execFileSync('git', ['-c', 'user.name=zf-test', '-c', 'user.email=zf@test', 'add', '-A'], { cwd: main });
    execFileSync('git', ['-c', 'user.name=zf-test', '-c', 'user.email=zf@test', 'commit', '-qm', 'init'], {
      cwd: main
    });

    const wt = makeTmpDir('zv-prestart-wt2');
    fs.rmdirSync(wt);
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'zf-prestart-wt2', wt], { cwd: main });

    // Simulate a task branch that changed dependencies: the worktree lockfile
    // no longer matches the main checkout's, so the copy fast path must
    // reject it. The drifted package.json also declares a dep missing from
    // the lockfile, making `npm ci` fail deterministically (out-of-sync).
    write(path.join(wt, 'package-lock.json'), '{"lockfileVersion":3,"name":"drifted"}');
    write(
      path.join(wt, 'package.json'),
      JSON.stringify({
        name: 'zf-prestart-fixture',
        version: '0.0.0',
        scripts: { typecheck: 'node -e "process.exit(0)"' },
        dependencies: { 'zf-missing-pkg': '^9.9.9' }
      })
    );

    const run = runPrestart(wt);
    expect(run.status).toBe(1);
    expect(run.out).toContain('FAILED');
    expect(run.out).not.toContain('copied from main');
  });
});

describe('prestart.sh — baseline failure', () => {
  it('exits 1 and injects the typecheck failure tail into stdout', () => {
    const tmp = makeFixture({
      typecheckCmd: 'node -e "console.error(\'fx-baseline-boom\'); process.exit(3)"'
    });
    seedCached(tmp);
    const run = runPrestart(tmp);
    expect(run.status).toBe(1);
    expect(run.out).toContain('baseline : FAIL');
    expect(run.out).toContain('fx-baseline-boom');
  });
});

describe('prestart.sh — hard gates (exit 78)', () => {
  it('exits 78 when node is absent from PATH', () => {
    const tmp = makeFixture();
    seedCached(tmp);
    // PATH containing only the binaries the script needs BEFORE the node check
    // (dirname); bash itself is spawned by absolute path.
    const bin = makeTmpDir('zv-prestart-bin');
    fs.symlinkSync(resolveBin('dirname'), path.join(bin, 'dirname'));
    const result = spawnSync(BASH, [path.join(tmp, PRESTART_REL)], {
      cwd: tmp,
      env: { PATH: bin },
      encoding: 'utf8'
    });
    expect(result.status).toBe(78);
    expect(`${result.stdout}${result.stderr}`).toContain('HARD BLOCK');
    expect(`${result.stdout}${result.stderr}`).toContain('node');
  });

  it('exits 78 when node major violates the engines floor (< 20)', () => {
    const tmp = makeFixture();
    const bin = makeTmpDir('zv-prestart-bin2');
    fs.symlinkSync(resolveBin('dirname'), path.join(bin, 'dirname'));
    fs.symlinkSync(resolveBin('npm'), path.join(bin, 'npm'));
    // node shim: reports major 18 for -p, a v18 version string otherwise.
    const shim = path.join(bin, 'node');
    fs.writeFileSync(shim, '#!/bin/sh\nif [ "$1" = "-p" ]; then echo 18; else echo v18.2.0; fi\n');
    fs.chmodSync(shim, 0o755);
    const result = spawnSync(BASH, [path.join(tmp, PRESTART_REL)], {
      cwd: tmp,
      env: { PATH: bin },
      encoding: 'utf8'
    });
    expect(result.status).toBe(78);
    expect(`${result.stdout}${result.stderr}`).toContain('engines');
  });
});
