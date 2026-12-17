/**
 * Warn-only scanner for `--option` tokens that the selected citty subcommand
 * does not define. citty (caret-pinned `^0.1.6`; verified line-by-line against
 * the installed 0.1.6 dist/index.mjs) parses non-strictly: unknown tokens are
 * stored verbatim and never reach the command, so copy-pasted stale flags were
 * silently ignored (the historical `--max-crops` / `--low-token` docs bug).
 * src/cli/index.ts surfaces them as stderr warnings before runMain; parse and
 * dispatch behavior are unchanged.
 *
 * Truth table for a `--token` (base name after stripping an `=value` suffix
 * and any leading `no-`; D = the matching defined arg key):
 *
 * | token                 | D             | D default | runtime outcome (citty 0.1.6)             | warned |
 * | --------------------- | ------------- | --------- | ----------------------------------------- | ------ |
 * | --lowTokenMode        | lowTokenMode  | false     | parsed normally                           | no     |
 * | --no-lowTokenMode     | lowTokenMode  | false     | parsed as false                           | no     |
 * | --p / --no-p (alias)  | provider      | varies    | alias-expanded; --no-p dies loudly (Zod)  | no     |
 * | --design-md           | designMd      | none      | works via args-proxy kebab fallback       | no     |
 * | --max-crops           | maxCrops      | '4'       | DEAD: default fills maxCrops pre-proxy    | yes    |
 * | kebab(lowTokenMode)   | lowTokenMode  | false     | DEAD: default shadows the proxy fallback  | yes    |
 * | --no-max-crops        | maxCrops      | '4'       | DEAD (same default shadowing)             | yes    |
 * | --no-design-md        | designMd      | none      | works (sets designMd=false via fallback)  | no     |
 * | --bogus               | —             | —         | stored under literal name, ignored        | yes    |
 *
 * Residual risks (accepted): single-dash tokens and `--version` are out of
 * scope (never warned); `--help`/`-h` anywhere in argv suppresses the scan
 * (runMain exits 0 with usage before parsing).
 */

/** Minimal structural view of a citty arg definition — only fields this scanner reads. */
export interface ScannableArgDef {
  type?: string;
  alias?: string | string[];
  default?: unknown;
}

export type ScannableArgs = Record<string, ScannableArgDef | undefined>;

/** Matches citty's bundled kebabCase for the camelCase arg keys used here. */
const toKebab = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/**
 * Return the base names of `--option` tokens in rawArgv that the given arg
 * definitions do not meaningfully honor, so the CLI can warn instead of
 * silently ignoring them. Duplicated tokens are reported once, in first-seen
 * order. Pure function: no I/O, no process access.
 */
export function findUnknownOptionTokens(rawArgv: string[], args: ScannableArgs): string[] {
  // runMain intercepts --help/-h anywhere in argv and exits 0 with usage
  // before parsing (citty dist/index.mjs runMain), so nothing is ignored then.
  if (rawArgv.some(a => a === '--help' || a === '-h')) return [];

  const defined = new Set<string>();
  const keyByKebab = new Map<string, string>();
  const withNonNullishDefault = new Set<string>();
  const aliases = new Set<string>();
  for (const [key, def] of Object.entries(args)) {
    if (!def) continue;
    defined.add(key);
    keyByKebab.set(toKebab(key), key);
    if (def.default != null) withNonNullishDefault.add(key);
    if (def.alias != null) {
      for (const a of Array.isArray(def.alias) ? def.alias : [def.alias]) aliases.add(a);
    }
  }

  const unknown: string[] = [];
  const seen = new Set<string>();
  const push = (name: string): void => {
    if (!seen.has(name)) {
      seen.add(name);
      unknown.push(name);
    }
  };

  for (const token of rawArgv) {
    if (token === '--') break; // citty treats everything after a bare `--` as positionals
    const m = /^--([^=]+)(?:=[\s\S]*)?$/.exec(token);
    if (!m) continue; // positionals, bare `--`, and single-dash short flags are out of scope
    const literal = m[1];
    if (literal === 'version') continue; // see docblock: --version quirk is not warned
    const negated = literal.startsWith('no-');
    const base = negated ? literal.slice(3) : literal;
    if (!base) continue;

    if (defined.has(base) || aliases.has(base)) continue;

    const key = keyByKebab.get(base);
    if (key) {
      // Kebab-form token for a defined key. If that key carries a non-nullish
      // default, citty fills the default onto the camelCase key before the
      // args proxy consults the kebab fallback (defaults loop precedes the
      // proxy), so the token is name-recognized but dead at runtime — warn.
      // Keys without a default (designMd) genuinely work via the fallback
      // and stay silent.
      if (withNonNullishDefault.has(key)) push(base);
      continue;
    }
    push(base);
  }
  return unknown;
}
