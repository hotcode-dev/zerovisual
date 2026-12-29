import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { ALLOWED_STYLE_PROPS } from '../../src/core/dom-extractor.js';

// Drift guard for zf-hdz-eab3d762: the docs-site claimed a 14-property
// extraction allowlist (including flexDirection/justifyContent/alignItems,
// which ALLOWED_STYLE_PROPS never contained) while the real constant is 35
// properties. Pin how-it-works.md's list to the constant (order included) and
// keep index.astro count-free so it cannot drift again.

const HOW_IT_WORKS = 'web/src/content/docs/guides/how-it-works.md';
const INDEX_ASTRO = 'web/src/pages/index.astro';

describe('docs CSS-extraction claims vs ALLOWED_STYLE_PROPS', () => {
  const md = readRepoFile(HOW_IT_WORKS);

  it('how-it-works.md lists exactly ALLOWED_STYLE_PROPS, in order', () => {
    const heading = md.match(/^2\. \*\*(\d+) Core Computed CSS Layout Properties:\*\*/m);
    expect(heading, 'CSS extraction heading missing from how-it-works.md').not.toBeNull();
    expect(Number(heading![1])).toBe(ALLOWED_STYLE_PROPS.length);

    const listLine = md.split('\n').find(line => line.trimStart().startsWith('`display`'));
    expect(listLine, 'property list line missing from how-it-works.md').toBeDefined();
    const documented = listLine!.match(/`([A-Za-z]+)`/g)!.map(token => token.slice(1, -1));
    expect(documented).toEqual([...ALLOWED_STYLE_PROPS]);
  });

  it('how-it-works.md never claims the never-extracted flex props', () => {
    for (const phantom of ['flexDirection', 'justifyContent', 'alignItems']) {
      expect(md, `${phantom} re-appeared in how-it-works.md`).not.toContain(phantom);
    }
  });

  it('index.astro makes no hardcoded computed-property count claim', () => {
    const astro = readRepoFile(INDEX_ASTRO);
    expect(astro).not.toMatch(/\b\d+\s+computed\b/);
  });
});
