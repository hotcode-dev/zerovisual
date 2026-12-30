import { describe, it, expect } from 'vitest';
import { readRepoFile } from '../helpers/read-repo-file.js';
import { HEX_COLOR_RE, extractColorsFromCssValue, parseColor } from '../../src/core/color.js';
import { parseDesignMd, diffDesignMdAgainstDom } from '../../src/core/design-md-parser.js';

describe('HEX_COLOR_RE (shared hex token regex)', () => {
  it('is the single shared source for hex tokens', () => {
    // Pins the exact pattern so a future copy in another file would fail here.
    expect(HEX_COLOR_RE.source).toBe('#[0-9a-fA-F]{3,8}\\b');
    expect(HEX_COLOR_RE.global).toBe(true);
  });

  it('matches 3-4, 6, and 8 digit hex tokens (upper and lower case)', () => {
    expect('#abc'.match(HEX_COLOR_RE)).toEqual(['#abc']);
    expect('#abcd'.match(HEX_COLOR_RE)).toEqual(['#abcd']);
    expect('#aabbcc'.match(HEX_COLOR_RE)).toEqual(['#aabbcc']);
    expect('#aabbccdd'.match(HEX_COLOR_RE)).toEqual(['#aabbccdd']);
    expect('#ABCDEF'.match(HEX_COLOR_RE)).toEqual(['#ABCDEF']);
  });

  it('rejects too-short, too-long, and non-hex candidates', () => {
    expect('#12'.match(HEX_COLOR_RE)).toBeNull();
    // 9 hex digits: \b fails at every backtrack position, so nothing matches.
    expect('#123456789'.match(HEX_COLOR_RE)).toBeNull();
    expect('#12g456'.match(HEX_COLOR_RE)).toBeNull();
    // \b after the hex run must hold: embedded letters defeat the boundary.
    expect('x#abc123y'.match(HEX_COLOR_RE)).toBeNull();
  });

  it('finds multiple tokens in one string', () => {
    expect('#ff0000 #00ff00'.match(HEX_COLOR_RE)).toEqual(['#ff0000', '#00ff00']);
    expect('border:#123456;'.match(HEX_COLOR_RE)).toEqual(['#123456']);
    expect('color:#ff0000;'.match(HEX_COLOR_RE)).toEqual(['#ff0000']);
  });

  it('stays safe under repeated String.match with the shared /g object', () => {
    const cssVal = 'linear-gradient(90deg, #8b5cf6, #ec4899)';
    const first = cssVal.match(HEX_COLOR_RE) ?? [];
    const second = cssVal.match(HEX_COLOR_RE) ?? [];
    expect(first).toEqual(['#8b5cf6', '#ec4899']);
    expect(second).toEqual(first);
    expect(HEX_COLOR_RE.lastIndex).toBe(0);
  });
});

describe('extractColorsFromCssValue (hex branch via shared regex)', () => {
  it('extracts mixed hex/rgba/hsla/oklch/oklab tokens', () => {
    const colors = extractColorsFromCssValue(
      'linear-gradient(135deg, #111827 0%, rgba(59, 130, 246, 0.3) 50%, hsla(280, 60%, 50%, 0.5))'
    );
    expect(colors).toHaveLength(3);
    expect(colors[0]).toEqual({ r: 0x11, g: 0x18, b: 0x27, a: 1 });
  });

  it('returns [] for none/empty and is repeat-safe on the same input', () => {
    expect(extractColorsFromCssValue('none')).toEqual([]);
    expect(extractColorsFromCssValue('')).toEqual([]);
    const val = '#2563eb, rgba(9, 13, 22, 0.4)';
    expect(extractColorsFromCssValue(val)).toEqual(extractColorsFromCssValue(val));
  });
});

describe('parseDesignMd (hex branch via shared regex)', () => {
  it('extracts hex colors from markdown and dedupes by RGB', () => {
    const spec = parseDesignMd(
      '# Design System\nPrimary: `#8b5cf6` (Electric Violet)\nSecondary: `#8b5cf6`\nSurface: `#090d16`'
    );
    expect(spec.colors).toHaveLength(2);
    const primary = spec.colors.find(c => c.raw === '#8b5cf6');
    expect(primary?.rgb).toEqual(parseColor('#8b5cf6'));
    expect(primary?.rgb).toMatchObject({ r: 0x8b, g: 0x5c, b: 0xf6 });
  });

  it('matches the CSS-extractor output for the same hex tokens', () => {
    const md = parseDesignMd('Colors: `#ff6600` and `#00ccff`');
    const css = extractColorsFromCssValue('a #ff6600 b #00ccff c');
    expect(md.colors.map(c => c.rgb)).toEqual(css);
  });
});

describe('parseColor (functional formats: alpha-token + percent-L helpers)', () => {
  it('rgb/rgba: missing alpha defaults to 1', () => {
    expect(parseColor('rgb(255, 0, 0)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('rgba(0, 255, 0, 1)')).toEqual({ r: 0, g: 255, b: 0, a: 1 });
  });

  it('rgb/rgba: decimal alpha is passed through unchanged', () => {
    expect(parseColor('rgba(0, 0, 255, 0.25)')).toEqual({ r: 0, g: 0, b: 255, a: 0.25 });
  });

  it('rgb/rgba: percent alpha equals its decimal equivalent', () => {
    expect(parseColor('rgb(255, 0, 0, 50%)').a).toBe(0.5);
    expect(parseColor('rgb(255, 0, 0, 50%)')).toEqual(parseColor('rgb(255, 0, 0, 0.5)'));
    // space-separated modern syntax goes through the same alpha path
    expect(parseColor('rgb(255 0 0 / 50%)').a).toBe(0.5);
  });

  it('hsl/hsla: missing alpha defaults to 1 and colors are exact', () => {
    expect(parseColor('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
  });

  it('hsl/hsla: decimal and percent alpha both parse to 0.5', () => {
    expect(parseColor('hsla(120, 100%, 50%, 0.5)')).toEqual({ r: 0, g: 255, b: 0, a: 0.5 });
    expect(parseColor('hsl(120, 100%, 50%, 50%)')).toEqual(parseColor('hsl(120, 100%, 50%, 0.5)'));
  });

  it('oklch: percent lightness equals absolute lightness (byte-identical output)', () => {
    expect(parseColor('oklch(50% 0.2 260)')).toEqual(parseColor('oklch(0.5 0.2 260)'));
  });

  it('oklch: missing alpha defaults to 1; percent and decimal alpha agree', () => {
    expect(parseColor('oklch(50% 0.2 260)').a).toBe(1);
    expect(parseColor('oklch(50% 0.2 260 / 50%)').a).toBe(0.5);
    expect(parseColor('oklch(0.5 0.2 260 / 50%)')).toEqual(parseColor('oklch(0.5 0.2 260 / 0.5)'));
  });

  it('oklab: percent lightness equals absolute lightness (byte-identical output)', () => {
    expect(parseColor('oklab(50% 0.1 0.2)')).toEqual(parseColor('oklab(0.5 0.1 0.2)'));
  });

  it('oklab: missing alpha defaults to 1; percent and decimal alpha agree', () => {
    expect(parseColor('oklab(0.5 0.1 0.2)').a).toBe(1);
    expect(parseColor('oklab(0.5 0.1 0.2 / 50%)').a).toBe(0.5);
    expect(parseColor('oklab(0.5 0.1 0.2 / 50%)')).toEqual(parseColor('oklab(0.5 0.1 0.2 / 0.5)'));
  });

  it('edge tokens: 0% and 100% alpha, and 0% lightness', () => {
    expect(parseColor('rgb(1, 2, 3, 0%)').a).toBe(0);
    expect(parseColor('rgb(1, 2, 3, 100%)').a).toBe(1);
    expect(parseColor('hsl(0, 100%, 0%)')).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    // oklch/oklab with 0% L hit the percent branch of parseMaybePercentToken
    expect(parseColor('oklch(0% 0 0)')).toEqual(parseColor('oklch(0 0 0)'));
    expect(parseColor('oklab(0% 0 0)')).toEqual(parseColor('oklab(0 0 0)'));
  });

  it('refactor guard: alpha/L blocks are deduplicated via module-private helpers', () => {
    const source = readRepoFile('src/core/color.ts');
    // The 4 copy-pasted "let a = 1; ..." blocks and 2 "let L = parseFloat(...)" blocks are gone.
    expect(source).not.toMatch(/let a = 1;/);
    expect(source).not.toMatch(/let L = parseFloat/);
    // Exactly one definition + four call sites of parseAlphaToken (rgb/hsl/oklch/oklab).
    expect(source.match(/parseAlphaToken\(/g)).toHaveLength(5);
    // Exactly one definition + two call sites of parseMaybePercentToken (oklch/oklab L).
    expect(source.match(/parseMaybePercentToken\(/g)).toHaveLength(3);
    // Helpers stay module-private: not re-exported from the public entry point.
    const indexSource = readRepoFile('src/index.ts');
    expect(indexSource).not.toContain('parseAlphaToken');
    expect(indexSource).not.toContain('parseMaybePercentToken');
  });
});

describe('parseColor (signed hue/chroma per CSS Color 4)', () => {
  it('hsl: negative hue parses to its positive equivalent, not the black fallback', () => {
    // hsl(-30deg …) ≡ hsl(330deg …): hue is an <angle> and may be negative.
    const parsed = parseColor('hsl(-30deg 60% 50%)');
    expect(parsed).toEqual({ r: 204, g: 51, b: 128, a: 1 });
    expect(parsed).toEqual(parseColor('hsl(330deg 60% 50%)'));
    // Regression guard: the unsigned hue capture used to fall through to black.
    expect(parsed).not.toEqual({ r: 0, g: 0, b: 0, a: 1 });
  });

  it('hsl: negative hue works in comma syntax and keeps hsla alpha', () => {
    expect(parseColor('hsl(-30, 60%, 50%)')).toEqual(parseColor('hsl(330deg 60% 50%)'));
    expect(parseColor('hsla(-30deg 60% 50% / 0.5)')).toEqual({ r: 204, g: 51, b: 128, a: 0.5 });
  });

  it('oklch: negative chroma parses to its positive-hue+180 equivalent, not black', () => {
    // oklch(L -C H) ≡ oklch(L C H+180): chroma is a <number> and may be negative.
    const parsed = parseColor('oklch(0.6 -0.05 200)');
    expect(parsed).toEqual({ r: 156, g: 117, b: 116, a: 1 });
    expect(parsed).toEqual(parseColor('oklch(0.6 0.05 20)'));
    expect(parsed).not.toEqual({ r: 0, g: 0, b: 0, a: 1 });
  });

  it('oklch: negative hue (with deg) parses like its positive equivalent', () => {
    expect(parseColor('oklch(0.6 -0.05 -160deg)')).toEqual(parseColor('oklch(0.6 0.05 20)'));
  });
});

describe('DESIGN.md signed-component regression (negative hue/chroma)', () => {
  it('parseDesignMd extracts negative-hue hsl and negative-chroma oklch into the palette', () => {
    const spec = parseDesignMd('# Design\n- Brand: `hsl(-30deg 60% 50%)`\n- Accent: `oklch(0.6 -0.05 200)`');
    const brand = spec.colors.find(c => c.raw === 'hsl(-30deg 60% 50%)');
    const accent = spec.colors.find(c => c.raw === 'oklch(0.6 -0.05 200)');
    expect(brand?.rgb).toEqual({ r: 204, g: 51, b: 128, a: 1 });
    expect(accent?.rgb).toEqual({ r: 156, g: 117, b: 116, a: 1 });
  });

  it('diffDesignMdAgainstDom: correctly-rendered negative-hue brand color emits no drift', () => {
    const spec = parseDesignMd('# Design\n- Brand: `hsl(-30deg 60% 50%)`');
    // The browser resolves hsl(-30deg 60% 50%) to rgb(204, 51, 128).
    const deltas = diffDesignMdAgainstDom(spec, { '.brand': { color: 'rgb(204, 51, 128)' } });
    expect(deltas).toEqual([]);
  });

  it('diffDesignMdAgainstDom: true positives survive (off-palette color still drifts)', () => {
    const spec = parseDesignMd('# Design\n- Brand: `hsl(-30deg 60% 50%)`');
    const deltas = diffDesignMdAgainstDom(spec, { '.brand': { color: 'rgb(255, 0, 0)' } });
    expect(deltas).toHaveLength(1);
    expect(deltas[0]?.property).toBe('color');
  });
});
