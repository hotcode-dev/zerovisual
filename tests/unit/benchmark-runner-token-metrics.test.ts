import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { extractFunctionSource } from '../helpers/extract-function-source.js';
import { readRepoFile } from '../helpers/read-repo-file.js';

// runner.ts is not importable in unit tests: it is a script that kicks off
// runBenchmark() on load (network + filesystem side effects) and its helpers
// are module-local. To cover tokenMetricsFrom without restructuring the
// module, we lift the function's actual source out of runner.ts, transpile it
// to plain JS, and pin its exact semantics — same approach as the
// pickEffectiveAnswer guard in benchmark-runner-effective-answer.test.ts.

const runnerSource = readRepoFile('benchmark/runner.ts');

const helperJs = ts.transpileModule(extractFunctionSource(runnerSource, 'runner.ts', 'tokenMetricsFrom'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
}).outputText;

const tokenMetricsFrom = new Function(`${helperJs}\nreturn tokenMetricsFrom;`)() as (res: {
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    image_tokens: number;
    reasoning_tokens: number;
  };
  latencyMs: number;
}) => {
  imageTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  latencyMs: number;
};

describe('runner.ts tokenMetricsFrom (module-local helper)', () => {
  const makeRes = (
    overrides: Partial<{ image: number; completion: number; reasoning: number; total: number; latency: number }> = {}
  ) => ({
    content: '',
    reasoning: '',
    usage: {
      prompt_tokens: 100,
      completion_tokens: overrides.completion ?? 40,
      total_tokens: overrides.total ?? 150,
      image_tokens: overrides.image ?? 25,
      reasoning_tokens: overrides.reasoning ?? 10
    },
    latencyMs: overrides.latency ?? 1234
  });

  it('maps all five usage/latency fields from a VlmResult', () => {
    expect(tokenMetricsFrom(makeRes({ image: 25, completion: 40, reasoning: 10, total: 150, latency: 1234 }))).toEqual({
      imageTokens: 25,
      completionTokens: 40,
      reasoningTokens: 10,
      totalTokens: 150,
      latencyMs: 1234
    });
  });

  it('carries zero-valued fields through unchanged', () => {
    expect(tokenMetricsFrom(makeRes({ image: 0, completion: 0, reasoning: 0, total: 0, latency: 0 }))).toEqual({
      imageTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      latencyMs: 0
    });
  });

  it('maps large token counts without truncation', () => {
    expect(
      tokenMetricsFrom(
        makeRes({ image: 1_000_000, completion: 999_999, reasoning: 888, total: 2_000_000, latency: 60_000 })
      )
    ).toEqual({
      imageTokens: 1_000_000,
      completionTokens: 999_999,
      reasoningTokens: 888,
      totalTokens: 2_000_000,
      latencyMs: 60_000
    });
  });

  it('returns exactly the five expected keys in order', () => {
    expect(Object.keys(tokenMetricsFrom(makeRes()))).toEqual([
      'imageTokens',
      'completionTokens',
      'reasoningTokens',
      'totalTokens',
      'latencyMs'
    ]);
  });

  it('does not leak promptTokens (kept inline at both call sites)', () => {
    expect(tokenMetricsFrom(makeRes())).not.toHaveProperty('promptTokens');
  });
});

describe('runner.ts token-metrics dedup (structural guard)', () => {
  it('defines tokenMetricsFrom exactly once', () => {
    expect(runnerSource.match(/function tokenMetricsFrom\(/g)).toHaveLength(1);
  });

  it('routes both writeTraceSession and buildRunResult through the helper via spread', () => {
    expect(runnerSource.match(/\.\.\.tokenMetricsFrom\(res\)/g)).toHaveLength(2);
    expect(runnerSource).toContain('...tokenMetricsFrom(res),');
  });

  it('keeps promptTokens and accuracyScore inline in the trace-session metrics object', () => {
    expect(runnerSource).toContain('promptTokens: res.usage.prompt_tokens,');
    expect(runnerSource).toContain('...tokenMetricsFrom(res),\n          accuracyScore');
  });

  it('leaves no duplicated inline 5-field mapping behind (single source of truth)', () => {
    // Each of the five source-field accesses must appear exactly once in the
    // file — inside tokenMetricsFrom itself. The console.log lines use
    // resA./resB. prefixes, so res. (bare) matches only the helper.
    for (const field of ['image_tokens', 'completion_tokens', 'reasoning_tokens', 'total_tokens']) {
      expect(runnerSource.match(new RegExp(`res\\.usage\\.${field}\\.`, 'g'))).toBeNull();
      expect(runnerSource.match(new RegExp(`res\\.usage\\.${field}`, 'g'))).toHaveLength(1);
    }
    expect(runnerSource.match(/res\.latencyMs/g)).toHaveLength(1);
    // The camelCase target keys must each appear exactly once as an
    // assignment — the single property assignment inside the helper.
    // (The VlmResult type declares `latencyMs: number;`, so we match the
    // `key: res.` assignment form, not a bare `key:`.)
    for (const key of ['imageTokens:', 'completionTokens:', 'reasoningTokens:', 'totalTokens:', 'latencyMs:']) {
      expect(runnerSource.match(new RegExp(key.replace(/[:]/g, '\\:') + ' res\\.', 'g'))).toHaveLength(1);
    }
  });
});
