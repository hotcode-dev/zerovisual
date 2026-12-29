import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { isExistingDirectory } from '../../src/cli/commands/fs-helpers.js';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { makeTmpDir, cleanupTmpDirs } from '../helpers/tmp-dir.js';

/**
 * Recursively collect .ts file paths under `dir` (paths relative to cwd).
 * Mirrors the traversal style of findDiffFiles/getImageFiles in the CLI commands.
 */
function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

const HELPER_REL = path.join('src', 'cli', 'commands', 'fs-helpers.ts');

describe('isExistingDirectory (shared CLI fs helper)', () => {
  afterEach(() => {
    cleanupTmpDirs();
  });

  it('returns true for an existing directory', () => {
    const dir = makeTmpDir('zerovisual-fshelpers-');
    expect(isExistingDirectory(dir)).toBe(true);
  });

  it('returns false for an existing regular file (the EEXIST-mkdir guard)', () => {
    const dir = makeTmpDir('zerovisual-fshelpers-');
    const file = path.join(dir, 'existing.json');
    fs.writeFileSync(file, '{}');
    expect(isExistingDirectory(file)).toBe(false);
  });

  it('returns false for a missing path so it safely takes the file branch', () => {
    const dir = makeTmpDir('zerovisual-fshelpers-');
    expect(isExistingDirectory(path.join(dir, 'missing'))).toBe(false);
  });

  it('returns false for an empty path string (statSync throws, never propagates)', () => {
    expect(isExistingDirectory('')).toBe(false);
  });
});

describe('isExistingDirectory dedupe source guards', () => {
  it('regression.ts imports the shared helper and no longer defines it locally', () => {
    const src = readRepoFile('src/cli/commands/regression.ts');
    expect(src).not.toContain('function isExistingDirectory');
    expect(src).toContain("import { isExistingDirectory } from './fs-helpers.js'");
  });

  it('optimize.ts imports the shared helper and no longer defines it locally', () => {
    const src = readRepoFile('src/cli/commands/optimize.ts');
    expect(src).not.toContain('function isExistingDirectory');
    expect(src).toContain("import { isExistingDirectory } from './fs-helpers.js'");
  });

  it('fs-helpers.ts is the only source file defining isExistingDirectory', () => {
    const offenders = collectTsFiles('src')
      .filter(f => f !== HELPER_REL)
      .filter(f => readRepoFile(f).includes('function isExistingDirectory'));
    expect(offenders).toEqual([]);
  });
});
