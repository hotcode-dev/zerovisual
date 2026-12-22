import { describe, it, expect } from 'vitest';
import { optimizeCommand } from '../../src/cli/commands/optimize.js';
import { designQaCommand } from '../../src/cli/commands/design-qa.js';
import { regressionCommand } from '../../src/cli/commands/regression.js';
import { estimateCommand } from '../../src/cli/commands/estimate.js';

// Reserved-alias guard for zf-hdz-7029af9f: citty's runMain intercepts
// -h/--help anywhere in argv and prints usage + exits 0 before parsing (see
// src/cli/unknown-args.ts docblock), so a single-dash arg alias of `h` is
// silently dead — the estimate command's `height` alias 'h' printed help
// instead of parsing, while the docs and `estimate --help` advertised it.
// This guard asserts no CLI command defines that alias, so the dead short
// flag cannot be re-introduced. Scope is deliberately narrow: only `h`, the
// single-dash alias colliding with a citty-reserved token. Commands are
// imported per-module (drift-guard pattern) because importing
// src/cli/index.ts would execute runMain at module load; future commands
// must extend COMMAND_ARGS to stay guarded.

const COMMAND_ARGS: Record<string, Record<string, unknown>> = {
  optimize: optimizeCommand.args as unknown as Record<string, unknown>,
  'design-qa': designQaCommand.args as unknown as Record<string, unknown>,
  regression: regressionCommand.args as unknown as Record<string, unknown>,
  estimate: estimateCommand.args as unknown as Record<string, unknown>
};

/** Return `<command>.<arg>` for every arg whose alias list contains `h`. */
export function findReservedAliasViolations(commands: Record<string, Record<string, unknown>>): string[] {
  const violations: string[] = [];
  for (const [command, args] of Object.entries(commands)) {
    for (const [argName, def] of Object.entries(args ?? {})) {
      const alias = (def as { alias?: string | string[] } | undefined)?.alias;
      const aliases = alias === undefined ? [] : Array.isArray(alias) ? alias : [alias];
      if (aliases.includes('h')) violations.push(`${command}.${argName}`);
    }
  }
  return violations;
}

describe('CLI reserved -h alias guard', () => {
  it('no CLI command defines a single-dash alias of h (citty intercepts -h before parsing)', () => {
    expect(findReservedAliasViolations(COMMAND_ARGS)).toEqual([]);
  });

  describe('negative controls — the detector flags a simulated re-introduction', () => {
    it('flags estimate.height when alias: h is re-added', () => {
      const args = { ...COMMAND_ARGS.estimate, height: { type: 'string', alias: 'h' } };
      expect(findReservedAliasViolations({ ...COMMAND_ARGS, estimate: args })).toEqual(['estimate.height']);
    });

    it('flags an alias array containing h', () => {
      const args = { ...COMMAND_ARGS.optimize, quality: { type: 'string', alias: ['q', 'h'] } };
      expect(findReservedAliasViolations({ ...COMMAND_ARGS, optimize: args })).toEqual(['optimize.quality']);
    });
  });
});
