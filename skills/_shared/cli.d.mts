/**
 * Type declarations for the runtime module skills/_shared/cli.mjs.
 *
 * cli.mjs is a plain-JS shipped artifact (not built by tsup), so tsc has no
 * types for it. This sibling .d.mts gives `npm run typecheck` and any test
 * that imports the module a typed view of its two exports.
 */
export function resolveLocalCli(cwd?: string, baseDir?: string): string | null;
export function runZerovisualCli(subcommand: string, argv?: string[]): never;
