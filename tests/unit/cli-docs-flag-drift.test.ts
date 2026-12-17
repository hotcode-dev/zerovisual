import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { optimizeCommand } from '../../src/cli/commands/optimize.js';
import { designQaCommand } from '../../src/cli/commands/design-qa.js';
import { regressionCommand } from '../../src/cli/commands/regression.js';
import { estimateCommand } from '../../src/cli/commands/estimate.js';

// Drift guard for zf-hdz-7a1c1828: the README and getting-started guide used
// to document --low-token / --design-md / --max-crops, names the citty CLI
// never defined (real keys: --lowTokenMode / --designMd / --maxCrops), and
// citty's non-strict parsing made copy-pasted examples fail silently. Extract
// every --flag from the zerovisual CLI code fences of both files and assert
// each is a defined arg of the command its fence invokes.

const COMMAND_ARGS: Record<string, Record<string, unknown>> = {
  optimize: optimizeCommand.args as unknown as Record<string, unknown>,
  'design-qa': designQaCommand.args as unknown as Record<string, unknown>,
  regression: regressionCommand.args as unknown as Record<string, unknown>,
  estimate: estimateCommand.args as unknown as Record<string, unknown>
};

// runMain-level flags that are never command args.
const ALLOWLIST = new Set(['--help', '--version']);

// A zerovisual CLI invocation line. Anchored at line start (after optional
// `npx`) so `npx skills add .../zerovisual-optimize` install lines — which
// contain the binary name as a path substring but carry no flags — cannot
// resolve a command (review round 0, N1 word-boundary concern).
const CLI_LINE = /^\s*(?:npx\s+)?(zerovisual-optimize|zerovisual)(?:\s+(design-qa|regression|optimize|estimate))?\b/;
const FLAG_TOKEN = /--[\w-]+/g;

/** Resolve the command a line invokes: name, null for bare `zerovisual`, undefined if not a CLI line. */
function resolveLineCommand(line: string): string | null | undefined {
  const m = CLI_LINE.exec(line);
  if (!m) return undefined;
  if (m[1] === 'zerovisual-optimize') return 'optimize';
  return m[2] ?? null;
}

function checkFence(fence: string[], commands: Record<string, Record<string, unknown>>, fileLabel: string): string[] {
  // Only fences that actually invoke a zerovisual CLI command are in scope;
  // install/playwright-config fences carry no CLI flags to check.
  if (!fence.some(line => CLI_LINE.test(line))) return [];
  const violations: string[] = [];
  let command: string | null | undefined;
  for (const line of fence) {
    const resolved = resolveLineCommand(line);
    if (resolved !== undefined) command = resolved;
    for (const token of line.match(FLAG_TOKEN) ?? []) {
      if (ALLOWLIST.has(token)) continue;
      if (command === undefined || command === null) {
        violations.push(`${token} in ${fileLabel}: flag with no resolved zerovisual command`);
        continue;
      }
      if (!Object.keys(commands[command] ?? {}).includes(token.slice(2))) {
        violations.push(`${token} in ${fileLabel}: not a defined arg of \`${command}\``);
      }
    }
  }
  return violations;
}

/** Extract CLI-fence --flag tokens from markdown text and return per-flag violations. */
export function findDocFlagViolations(
  fileText: string,
  commands: Record<string, Record<string, unknown>> = COMMAND_ARGS,
  fileLabel = '<text>'
): string[] {
  const violations: string[] = [];
  let inFence = false;
  let fence: string[] = [];
  for (const line of fileText.split('\n')) {
    if (/^```/.test(line)) {
      if (inFence) violations.push(...checkFence(fence, commands, fileLabel));
      inFence = !inFence;
      fence = []; // command resolution resets at every fence boundary (review round 0, N1)
      continue;
    }
    if (inFence) fence.push(line);
  }
  return violations;
}

describe('CLI docs flag drift guard', () => {
  it('README.md documents only flags its CLI fences actually define', () => {
    expect(findDocFlagViolations(readRepoFile('README.md'), COMMAND_ARGS, 'README.md')).toEqual([]);
  });

  it('getting-started.md documents only flags its CLI fences actually define', () => {
    expect(
      findDocFlagViolations(
        readRepoFile('web/src/content/docs/guides/getting-started.md'),
        COMMAND_ARGS,
        'getting-started.md'
      )
    ).toEqual([]);
  });

  describe('negative controls — the guard fails when docs/CLI drift', () => {
    it('flags the historical dead kebab names this task existed to remove', () => {
      const text = ['```bash', 'npx zerovisual optimize ./x.png --low-token', '```'].join('\n');
      expect(findDocFlagViolations(text)).toEqual([expect.stringContaining('--low-token')]);
    });

    it('flags a documented flag after its command arg is renamed/removed', () => {
      // Simulate a future rename: design-qa no longer defines designMd.
      const renamed: Record<string, Record<string, unknown>> = {
        ...COMMAND_ARGS,
        'design-qa': { ...COMMAND_ARGS['design-qa'] }
      };
      delete renamed['design-qa'].designMd;
      const text = ['```bash', 'npx zerovisual design-qa --url http://x --designMd ./D.md', '```'].join('\n');
      expect(findDocFlagViolations(text, renamed)).toEqual([expect.stringContaining('--designMd')]);
    });

    it('attributes flags per command (a design-qa flag in a regression fence is a violation)', () => {
      const text = ['```bash', 'npx zerovisual regression --input ./r --penpot ./d.svg', '```'].join('\n');
      expect(findDocFlagViolations(text)).toEqual([expect.stringContaining('--penpot')]);
    });

    it('resets command resolution at fence boundaries — no stale cross-fence inheritance', () => {
      // The --penpot line precedes any invocation inside its own fence: with
      // stale inheritance from the design-qa fence it would silently pass.
      const text = [
        '```bash',
        'npx zerovisual design-qa --url http://x',
        '```',
        '',
        '```bash',
        '  --penpot ./d.svg',
        'npx zerovisual regression --input ./r',
        '```'
      ].join('\n');
      expect(findDocFlagViolations(text)).toEqual([expect.stringContaining('--penpot')]);
    });

    it('allowlists --help/--version and accepts valid flags', () => {
      const text = [
        '```bash',
        'npx zerovisual optimize --help',
        'npx zerovisual --version',
        'npx zerovisual optimize ./x.png --provider anthropic --lowTokenMode --json',
        '```'
      ].join('\n');
      expect(findDocFlagViolations(text)).toEqual([]);
    });
  });
});
