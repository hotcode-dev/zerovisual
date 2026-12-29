import fs from 'node:fs';

/**
 * Returns true when `p` is an existing directory. Shared by the dual `--output`
 * contracts of regression.ts and optimize.ts: an output path is treated as the
 * exact payload/output file unless it is an existing directory, so an existing
 * regular file never falls into the directory branch and crashes `mkdirSync`
 * with EEXIST. Unstatable paths (missing, empty, permission errors) are not
 * directories, so they safely take the file branch.
 */
export function isExistingDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
