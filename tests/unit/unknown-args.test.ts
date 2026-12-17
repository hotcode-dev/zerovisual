import { describe, it, expect } from 'vitest';
import { findUnknownOptionTokens, type ScannableArgs } from '../../src/cli/unknown-args.js';
import { optimizeCommand } from '../../src/cli/commands/optimize.js';
import { designQaCommand } from '../../src/cli/commands/design-qa.js';

// Unit tests for the warn-only unknown-option scanner (zf-hdz-7a1c1828).
// Contracts mirror citty ^0.1.6 parse semantics verified against the
// installed dist/index.mjs (see the truth table in src/cli/unknown-args.ts).

const optimizeArgs = optimizeCommand.args as unknown as ScannableArgs;
const designQaArgs = designQaCommand.args as unknown as ScannableArgs;

describe('findUnknownOptionTokens', () => {
  it('accepts defined camelCase flags, aliases, and positionals', () => {
    expect(
      findUnknownOptionTokens(['./x.png', '--provider', 'anthropic', '--lowTokenMode', '--json'], optimizeArgs)
    ).toEqual([]);
    expect(findUnknownOptionTokens(['--p', 'openai'], optimizeArgs)).toEqual([]); // provider alias
  });

  it('warns on unknown --options, including =value form, deduplicated in first-seen order', () => {
    expect(findUnknownOptionTokens(['--bogus'], optimizeArgs)).toEqual(['bogus']);
    expect(findUnknownOptionTokens(['--bogus=1', '--other', '--bogus'], optimizeArgs)).toEqual(['bogus', 'other']);
  });

  it('warns on kebab forms of keys with non-nullish defaults (dead at runtime)', () => {
    // maxCrops defaults to '4' and lowTokenMode defaults to false: citty fills
    // the default onto the camelCase key before the args proxy consults the
    // kebab fallback, so these name-recognized tokens are silently dead.
    // This is the exact blind spot review round 0 (M1) flagged: the scanner
    // must warn on the historical dead names, not just truly unknown ones.
    expect(findUnknownOptionTokens(['--max-crops', '4'], designQaArgs)).toEqual(['max-crops']);
    expect(findUnknownOptionTokens(['--low-token-mode'], designQaArgs)).toEqual(['low-token-mode']);
    expect(findUnknownOptionTokens(['--low-token-mode'], optimizeArgs)).toEqual(['low-token-mode']);
    // Negated dead forms are dead the same way (default shadows the fallback).
    expect(findUnknownOptionTokens(['--no-max-crops'], designQaArgs)).toEqual(['max-crops']);
  });

  it('stays silent on the kebab form of a key with no default (works via proxy fallback)', () => {
    // designMd has no default, so --design-md genuinely resolves through
    // citty's args-proxy kebab fallback — warning would be a false positive.
    expect(findUnknownOptionTokens(['--design-md', './D.md'], designQaArgs)).toEqual([]);
    expect(findUnknownOptionTokens(['--no-design-md'], designQaArgs)).toEqual([]);
  });

  it('treats --no-<alias> as known (citty alias-expands it; downstream failure is loud, not silent)', () => {
    // --no-p sets provider=false, which TargetProviderSchema rejects loudly.
    // Accepted residual risk (review round 1, nit 1): not warned, documented
    // in the unknown-args.ts truth table.
    expect(findUnknownOptionTokens(['--no-p'], optimizeArgs)).toEqual([]);
  });

  it('suppresses the whole scan when help is requested anywhere in argv', () => {
    // runMain intercepts --help/-h at any position and exits 0 with usage
    // before parsing (review round 1, nit 2: checked on the full argv).
    expect(findUnknownOptionTokens(['optimize', '--help', '--bogus'], optimizeArgs)).toEqual([]);
    expect(findUnknownOptionTokens(['--bogus', '-h'], optimizeArgs)).toEqual([]);
  });

  it('never warns --version (runMain honors it only as the sole arg — pre-existing quirk)', () => {
    expect(findUnknownOptionTokens(['--version'], optimizeArgs)).toEqual([]);
  });

  it('stops option scanning at a bare -- separator (everything after is positional)', () => {
    expect(findUnknownOptionTokens(['./x.png', '--', '--weird-filename.png'], optimizeArgs)).toEqual([]);
  });

  it('ignores single-dash tokens and positionals (out of scope: --option tokens only)', () => {
    expect(findUnknownOptionTokens(['./x.png', '-p', 'openai', '-z'], optimizeArgs)).toEqual([]);
  });
});
