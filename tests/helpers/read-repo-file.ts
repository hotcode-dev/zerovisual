import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Read a file from the repo root, path given relative to the repo root.
 * Shared test helper — replaces the copy-pasted readFileSync(fileURLToPath(
 * new URL(...))) one-liner duplicated across the benchmark/custom-css/
 * web-markdown regression guards.
 */
export const readRepoFile = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');
