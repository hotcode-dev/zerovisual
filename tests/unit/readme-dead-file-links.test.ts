import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';

// Regression guard for zf-hdz-d46224fb (Ponytail Rung 1):
//  The README "Complete Documentation & Guides" section linked the docs
//  source at a maintainer-local absolute path —
//  [`/web`](file:///Users/ntsd/git/hotcode/zerovisual/web) — a file:// href
//  that resolves on no machine but the author's, so the front-page
//  documentation link was dead for every other reader on GitHub, npm, and
//  CI. Replaced with the repo-relative [`/web`](web); the surrounding
//  sentence and the rest of the section are unchanged.
describe('README: dead file:/// local-path link removed', () => {
  const readme = readRepoFile('README.md');

  it('contains no file-scheme links or machine-local absolute paths', () => {
    expect(readme).not.toContain('file:///');
    expect(readme).not.toContain('/Users/');
  });

  it('links the docs source via a repo-relative path', () => {
    expect(readme).toContain('[`/web`](web)');
  });

  it('keeps the surrounding section intact', () => {
    expect(readme).toContain('## 📚 Complete Documentation & Guides');
    expect(readme).toContain('npm run docs:dev');
  });
});
