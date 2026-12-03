import ts from 'typescript';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { extractFunctionSource } from '../helpers/extract-function-source.js';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { makeTmpDir, cleanupTmpDirs } from '../helpers/tmp-dir.js';
import fs from 'node:fs';
import nodePath from 'node:path';

// export-web-data.ts is not importable in unit tests: it is a script that runs
// exportWebData() on load (filesystem + sharp side effects) and
// buildSessionMetrics is module-local. To cover it without restructuring the
// module, we lift the function's actual source out of export-web-data.ts,
// transpile it to plain JS, and pin its exact semantics — same technique as
// benchmark-runner-effective-answer.test.ts.

const source = readRepoFile('benchmark/export-web-data.ts');

const buildSessionMetrics = new Function(
  `${
    ts.transpileModule(extractFunctionSource(source, 'export-web-data.ts', 'buildSessionMetrics'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText
  }
return buildSessionMetrics;`
)() as (session: any, caseId: string, mode: 'without' | 'with', fallbacks: any) => any;

// readLatestSession reads from disk, so it is lifted with fs/path injected.
const readLatestSession = new Function(
  'fs',
  'path',
  `${
    ts.transpileModule(extractFunctionSource(source, 'export-web-data.ts', 'readLatestSession'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText
  }
return readLatestSession;`
)(fs, nodePath) as (sessionFiles: string[], caseId: string, sessionsDir: string, mode: 'without' | 'with') => any;

const FALLBACKS = {
  resolution: { width: 700, height: 500 },
  payloadBytes: 999,
  imageTokens: 777,
  completionTokens: 1111,
  reasoningTokens: 2222,
  totalTokens: 3333,
  latencyMs: 4444
};

function sessionWithMetrics(metrics: Record<string, number> | undefined) {
  return {
    id: 'session-case1-without',
    inputImage: { resolution: { width: 800, height: 600 }, bytes: 555 },
    metrics,
    output: { content: 'answer text', reasoning: 'reasoning text' }
  };
}

describe('buildSessionMetrics (benchmark/export-web-data.ts)', () => {
  it('preserves legitimate 0 measurements instead of substituting fabricated fallbacks', () => {
    const out = buildSessionMetrics(
      sessionWithMetrics({
        completionTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        latencyMs: 0,
        accuracyScore: 0
      }),
      'case1',
      'without',
      FALLBACKS
    );
    expect(out.completionTokens).toBe(0);
    expect(out.reasoningTokens).toBe(0);
    expect(out.totalTokens).toBe(0);
    expect(out.latencyMs).toBe(0);
    expect(out.accuracyScore).toBe(0);
  });

  it('preserves 0 in "with" mode as well', () => {
    const out = buildSessionMetrics(
      sessionWithMetrics({
        completionTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        latencyMs: 0,
        accuracyScore: 0
      }),
      'case1',
      'with',
      FALLBACKS
    );
    expect(out.completionTokens).toBe(0);
    expect(out.reasoningTokens).toBe(0);
    expect(out.totalTokens).toBe(0);
    expect(out.latencyMs).toBe(0);
    expect(out.accuracyScore).toBe(0);
  });

  it('still substitutes fallbacks for genuinely absent (undefined) fields', () => {
    const out = buildSessionMetrics(sessionWithMetrics(undefined), 'case1', 'without', FALLBACKS);
    expect(out.completionTokens).toBe(1111);
    expect(out.reasoningTokens).toBe(2222);
    expect(out.totalTokens).toBe(3333);
    expect(out.latencyMs).toBe(4444);
    expect(out.sessionId).toBe('session-case1-without');
  });

  it('handles mixed present-zero, present-nonzero, and absent fields independently', () => {
    const out = buildSessionMetrics(
      sessionWithMetrics({ completionTokens: 0, totalTokens: 42, latencyMs: 0 }),
      'case1',
      'with',
      FALLBACKS
    );
    expect(out.completionTokens).toBe(0);
    expect(out.reasoningTokens).toBe(2222); // absent → fallback
    expect(out.totalTokens).toBe(42); // nonzero → preserved
    expect(out.latencyMs).toBe(0);
  });

  it('uses a simulated sessionId and all fallbacks when no session trace exists', () => {
    const out = buildSessionMetrics(null, 'case1', 'without', FALLBACKS);
    expect(out.sessionId).toBe('simulated-case1-without');
    expect(out.imagePayloadBytes).toBe(999);
    expect(out.imageTokens).toBe(777);
    expect(out.completionTokens).toBe(1111);
    expect(out.reasoningTokens).toBe(2222);
    expect(out.totalTokens).toBe(3333);
    expect(out.latencyMs).toBe(4444);
  });

  it('keeps non-zero real measurements untouched', () => {
    const out = buildSessionMetrics(
      sessionWithMetrics({
        imageTokens: 100,
        completionTokens: 40,
        reasoningTokens: 30,
        totalTokens: 170,
        latencyMs: 1500,
        accuracyScore: 70
      }),
      'case1',
      'without',
      FALLBACKS
    );
    expect(out.imageTokens).toBe(100);
    expect(out.completionTokens).toBe(40);
    expect(out.reasoningTokens).toBe(30);
    expect(out.totalTokens).toBe(170);
    expect(out.latencyMs).toBe(1500);
    expect(out.accuracyScore).toBe(70);
  });

  it('pins the pre-existing imageTokens guard: 0 still falls back (unchanged behavior)', () => {
    const out = buildSessionMetrics(sessionWithMetrics({ imageTokens: 0 }), 'case1', 'without', FALLBACKS);
    expect(out.imageTokens).toBe(777);
  });

  it('applies the per-mode accuracy fallbacks', () => {
    // session present, accuracy missing → 65 for both modes
    expect(buildSessionMetrics(sessionWithMetrics({}), 'c', 'without', FALLBACKS).accuracyScore).toBe(65);
    expect(buildSessionMetrics(sessionWithMetrics({}), 'c', 'with', FALLBACKS).accuracyScore).toBe(65);
    // no session → with mode simulates a 100% pass, without mode stays 65
    expect(buildSessionMetrics(null, 'c', 'with', FALLBACKS).accuracyScore).toBe(100);
    expect(buildSessionMetrics(null, 'c', 'without', FALLBACKS).accuracyScore).toBe(65);
  });
});

// readLatestSession: the deduplicated latest-session lookup in
// exportWebData(). Lifted from source (above); fs/path injected so the
// lifted function can do its real disk reads.
describe('readLatestSession (benchmark/export-web-data.ts)', () => {
  let sessionsDir: string;
  const traceA = { id: 'trace-a', metrics: { imageTokens: 1 } };
  const traceB = { id: 'trace-b', metrics: { imageTokens: 2 } };

  beforeEach(() => {
    sessionsDir = makeTmpDir('zv-read-latest-session-');
  });
  afterEach(() => {
    cleanupTmpDirs();
  });

  const write = (name: string, content: string | object) =>
    fs.writeFileSync(nodePath.join(sessionsDir, name), typeof content === 'string' ? content : JSON.stringify(content));

  it('returns null when no session file matches the case/mode', () => {
    expect(readLatestSession([], 'case-x', sessionsDir, 'without')).toBeNull();
    expect(readLatestSession([], 'case-x', sessionsDir, 'with')).toBeNull();
    // files exist but for a different case
    write('session-other-case-with-1.json', traceA);
    expect(readLatestSession(['session-other-case-with-1.json'], 'case-x', sessionsDir, 'with')).toBeNull();
  });

  it('returns the parsed JSON of the lexicographically latest matching file', () => {
    write('session-case-x-with-100.json', traceA);
    write('session-case-x-with-2.json', traceB); // sort: "...-100" < "...-2" → "2" is the latest
    const out = readLatestSession(
      ['session-case-x-with-100.json', 'session-case-x-with-2.json'],
      'case-x',
      sessionsDir,
      'with'
    );
    expect(out).toEqual(traceB);
  });

  it('ignores files that do not carry the exact mode prefix (with- vs without-)', () => {
    write('session-case-x-without-5.json', traceA);
    // 'with-' must not prefix-match 'without-' (trailing hyphen)
    expect(readLatestSession(['session-case-x-without-5.json'], 'case-x', sessionsDir, 'with')).toBeNull();
    expect(readLatestSession(['session-case-x-without-5.json'], 'case-x', sessionsDir, 'without')).toEqual(traceA);
  });

  it('returns the same parsed object for both modes when both files exist', () => {
    write('session-case-x-without-1.json', traceA);
    write('session-case-x-with-1.json', traceB);
    const files = ['session-case-x-without-1.json', 'session-case-x-with-1.json'];
    expect(readLatestSession(files, 'case-x', sessionsDir, 'without')).toEqual(traceA);
    expect(readLatestSession(files, 'case-x', sessionsDir, 'with')).toEqual(traceB);
  });

  it('returns null when the latest matching file is not valid JSON', () => {
    write('session-case-x-with-1.json', '{not json');
    expect(readLatestSession(['session-case-x-with-1.json'], 'case-x', sessionsDir, 'with')).toBeNull();
  });

  it('returns null when the listed file is missing or unreadable on disk', () => {
    expect(readLatestSession(['session-case-x-with-missing.json'], 'case-x', sessionsDir, 'with')).toBeNull();
  });
});
