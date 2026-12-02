#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Shared resolver/shim for the zerovisual CLI Agent Skill entrypoints.
// Single home for the resolve-and-run logic so skills/*/scripts/*.mjs stay thin
// wrappers. Resolution order (unchanged from the per-skill scripts):
//   1. repo-root dist -> <root>/dist/cli/index.js
//   2. cwd dist       -> <cwd>/dist/cli/index.js
//   3. npm-installed  -> <cwd>/node_modules/zerovisual/dist/cli/index.js
// Falls back to `npx --yes zerovisual <subcommand>` when none are present.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolve the local CLI entrypoint, or null when none is present.
 * @param {string} [cwd] working dir to probe for dist/ and node_modules/.
 * @param {string} [baseDir] base for the repo-root candidate (defaults to this
 *   module's own dir); overridable in tests to make the ordering deterministic.
 * @returns {string | null}
 */
export function resolveLocalCli(cwd = process.cwd(), baseDir = __dirname) {
  const candidatePaths = [
    path.resolve(baseDir, '../../dist/cli/index.js'),
    path.resolve(cwd, 'dist/cli/index.js'),
    path.resolve(cwd, 'node_modules/zerovisual/dist/cli/index.js')
  ];
  return candidatePaths.find(p => fs.existsSync(p)) ?? null;
}

/**
 * Resolve + run the zerovisual CLI: local dist first, npx fallback.
 * Streams stdio through and exits with the CLI's own exit code.
 * @param {string} subcommand e.g. 'design-qa' | 'regression' | 'optimize' | 'estimate'.
 * @param {string[]} [argv] forwarded CLI arguments.
 */
export function runZerovisualCli(subcommand, argv = []) {
  const localCli = resolveLocalCli();

  if (localCli) {
    const res = spawnSync(process.execPath, [localCli, subcommand, ...argv], { stdio: 'inherit' });
    process.exit(res.status ?? 0);
  } else {
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const res = spawnSync(npxCmd, ['--yes', 'zerovisual', subcommand, ...argv], { stdio: 'inherit' });
    process.exit(res.status ?? 0);
  }
}
