import { createRequire } from 'node:module';

// Single source of truth for the CLI version: package.json, read at RUNTIME.
//
// Runtime, not build-time: the release workflow builds BEFORE `npm version`
// bumps package.json, so anything baked at build time would freeze the
// pre-bump version. A runtime read keeps --version/--help in sync with
// whatever package.json ships, with zero extra steps in the bump flow.
//
// Path depth: `../../package.json` is two levels up from every execution
// context — src/cli/ (dev/vitest), dist/cli/index.js (tsup CLI entry, where
// this module is inlined), and node_modules/zerovisual/dist/cli/ (installed
// tarball: npm always ships package.json at the root, `files` array aside).
//
// Kept as a separate import-safe module: src/cli/index.ts runs runMain at top
// level and is not importable under vitest, so the behavioral read-test
// surface lives here.
const pkgRequire = createRequire(import.meta.url);
const pkg = pkgRequire('../../package.json') as { version: string };

export const cliVersion: string = pkg.version;
