import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-bfbaca84 (Ponytail Rung 1):
// runDesignQaCommand in src/cli/commands/design-qa.ts re-checked
// fs.existsSync(penpotPath) right before parsing Penpot tokens, but the
// loud-fail guard earlier in the same function already threw for a missing
// --penpot path, and only synchronous work (loadImpeccableConfig,
// loadDesignMdFromWorkspace, mkdirSync) runs between the two. existsSync
// resolves relative paths against process.cwd() exactly like the guard's
// path.resolve(process.cwd(), penpotPath), so the conjunct was always true
// when penpotPath was truthy — dead code. The re-check was removed; behavior
// is unchanged (missing paths still throw from the guard).
const src = readRepoFile('src/cli/commands/design-qa.ts');

describe('design-qa: unreachable --penpot existsSync re-check removed', () => {
  it('no longer re-checks fs.existsSync(penpotPath) before parsing tokens', () => {
    expect(src).not.toContain('fs.existsSync(penpotPath)');
    expect(src).not.toContain('if (penpotPath && fs.existsSync');
  });

  it('parses tokens under a plain `if (penpotPath)` branch', () => {
    expect(src).toContain('if (penpotPath) {');
  });

  it('keeps the loud-fail guard that makes the re-check dead (do not weaken)', () => {
    expect(src).toContain('[ZeroVisual] --penpot path does not exist:');
    expect(src).toContain('path.resolve(process.cwd(), penpotPath)');
    expect(src).toMatch(/if \(!fs\.existsSync\(resolvedPenpot\)\) \{\s*throw new Error/);
  });

  it('keeps exactly two existsSync guards (penpot + designMd) and no others', () => {
    // One each for --penpot and --designMd; a third would reintroduce the
    // redundant re-check somewhere in this command.
    expect((src.match(/fs\.existsSync\(/g) ?? []).length).toBe(2);
  });

  it('keeps the parse-once comment block and the token-parsing body', () => {
    expect(src).toContain('Parse Penpot tokens once');
    expect(src).toContain("fs.readFileSync(penpotPath, 'utf-8')");
    expect(src).toContain('parsePenpotTokens(content,');
  });

  it('keeps the adjacent --designMd loud-fail guard untouched', () => {
    expect(src).toContain('[ZeroVisual] --designMd path does not exist:');
    expect(src).toContain('path.resolve(process.cwd(), designMdPath)');
  });
});
