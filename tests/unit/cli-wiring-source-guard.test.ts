import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Source guard for the zf-hdz-7a1c1828 scanner wiring (review round 0, M2):
// src/cli/index.ts executes runMain at module top level and is not import-safe
// under vitest, and the task forbids spawning the built binary from tests —
// so nothing at runtime proves the scanner is actually called. Same
// source-level pattern as tests/unit/benchmark-summary-drift.test.ts: assert
// the wiring structure directly from the source text.

const src = readRepoFile('src/cli/index.ts');

describe('src/cli/index.ts wires findUnknownOptionTokens into both dispatch branches', () => {
  it('imports the scanner from ./unknown-args.js', () => {
    expect(src).toMatch(/import\s*\{[^}]*\bfindUnknownOptionTokens\b[^}]*\}\s*from\s*'\.\/unknown-args\.js'/);
  });

  it('invokes the scanner before runMain', () => {
    const callIdx = src.indexOf('findUnknownOptionTokens(');
    const runMainIdx = src.indexOf('runMain(');
    expect(callIdx).toBeGreaterThan(-1);
    expect(runMainIdx).toBeGreaterThan(callIdx);
  });

  it('covers both dispatch paths: the optimize-direct alias and the main subcommands', () => {
    // The scan must select args from optimizeCommand (the `zerovisual-optimize`
    // direct binary) and from the resolved mainCommand subcommand, mirroring
    // the two runMain branches it precedes.
    expect(src).toMatch(/isOptimizeDirect[\s\S]*optimizeCommand/);
    expect(src).toMatch(/mainCommand\.subCommands/);
    expect(src).toMatch(/runMain\(optimizeCommand\)/);
    expect(src).toMatch(/runMain\(mainCommand\)/);
  });

  it('warns on stderr via console.warn (keeps --json stdout payloads parseable)', () => {
    expect(src).toContain('console.warn(');
  });

  it('does not re-export the scanner from the package entrypoint', () => {
    expect(readRepoFile('src/index.ts')).not.toContain('unknown-args');
  });
});
