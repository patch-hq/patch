// The stylesheet is a system, not a pile (src/styles/README.md). These are the
// rules that keep it one: a manifest that only imports, every file imported
// once and in layer order, files small enough to read, and sizes, layers and
// colours taken from tokens rather than typed in again.
//
// Source-scanned, like minFontSize.test.ts, so it covers every rule including
// ones no route currently renders.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { readStylesheet } from '../styles/readAppCss.js';

const SRC = resolve(process.cwd(), 'src');
const STYLES = join(SRC, 'styles');
const LAYERS = ['tokens', 'base', 'primitives', 'shell', 'features'] as const;

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return cssFiles(path);
    return name.endsWith('.css') ? [relative(STYLES, path)] : [];
  });
}

const manifest = readFileSync(join(SRC, 'index.css'), 'utf8');
const imported = [...manifest.matchAll(/^@import '\.\/styles\/([^']+)';$/gm)].map(
  (m) => m[1] as string,
);
const files = cssFiles(STYLES);
const withoutComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every declaration of `prop` outside the token files, as `file: value`. */
function declarations(prop: string): { file: string; value: string }[] {
  const re = new RegExp(`(?:^|[\\s;{])${prop}:\\s*([^;}]+)`, 'g');
  return files
    .filter((f) => !f.startsWith('tokens/'))
    .flatMap((file) =>
      [...withoutComments(readStylesheet(file)).matchAll(re)].map((m) => ({
        file,
        value: (m[1] as string).trim(),
      })),
    );
}

describe('src/styles is one system', () => {
  it('index.css is only a manifest of imports', () => {
    const rest = withoutComments(manifest)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('@import '));
    expect(rest).toEqual([]);
  });

  it('imports every stylesheet exactly once, and nothing that is not there', () => {
    expect([...imported].sort()).toEqual([...files].sort());
    expect(new Set(imported).size).toBe(imported.length);
  });

  it('imports the layers in order: tokens, base, primitives, shell, features', () => {
    const ranks = imported.map((f) => LAYERS.findIndex((l) => f.startsWith(`${l}/`)));
    expect(ranks).not.toContain(-1);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it('keeps every file small enough to read', () => {
    const long = files
      .map((f) => ({ f, lines: readStylesheet(f).split('\n').length }))
      .filter(({ lines }) => lines > 1200)
      .map(({ f, lines }) => `${f}: ${lines} lines — split it by component`);
    expect(long).toEqual([]);
  });

  it('stacks anything above its own component with a --z layer token', () => {
    const raw = declarations('z-index').filter(
      ({ value }) => /^\d+$/.test(value) && Number(value) > 10,
    );
    expect(raw.map(({ file, value }) => `${file}: z-index ${value}`)).toEqual([]);
  });

  it('sets UI text sizes from the type scale; only display headings are bespoke', () => {
    const raw = declarations('font-size').filter(({ value }) => {
      const px = /^([0-9.]+)px$/.exec(value);
      return px !== null && Number(px[1]) <= 18;
    });
    expect(raw.map(({ file, value }) => `${file}: font-size ${value}`)).toEqual([]);
  });

  it('rounds corners from the radius scale where the scale has the size', () => {
    const onScale = new Set(['4px', '6px', '8px', '10px', '16px', '999px']);
    const raw = declarations('border-radius').filter(({ value }) => onScale.has(value));
    expect(raw.map(({ file, value }) => `${file}: border-radius ${value}`)).toEqual([]);
  });

  // Spacing that lands on the scale (4 · 8 · 12 · 16 · 24 · 32 · 48) takes its
  // --space token. The rest is off the scale: it may only shrink.
  describe('spacing', () => {
    const SCALE = new Set([4, 8, 12, 16, 24, 32, 48]);
    const OFF_SCALE_LITERALS_MAX = 1172;
    const literals = declarations('(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z-]+)?')
      .filter(({ value }) => !/calc\(|env\(/.test(value))
      .flatMap(({ file, value }) =>
        [...value.matchAll(/(?<![\w.-])(\d+)px\b/g)].map((m) => ({ file, px: Number(m[1]) })),
      );

    it('uses the space tokens where the scale has the size', () => {
      expect(
        literals.filter(({ px }) => SCALE.has(px)).map(({ file, px }) => `${file}: ${px}px`),
      ).toEqual([]);
    });

    it('does not add spacing literals that are off the scale', () => {
      expect(literals.filter(({ px }) => px !== 0 && !SCALE.has(px)).length).toBeLessThanOrEqual(
        OFF_SCALE_LITERALS_MAX,
      );
    });
  });

  it('names fonts through the --font tokens, not families typed in again', () => {
    const raw = [...declarations('font-family'), ...declarations('font')].filter(({ value }) =>
      /['"]/.test(value),
    );
    expect(raw.map(({ file, value }) => `${file}: ${value}`)).toEqual([]);
  });

  // A pill with text in it is a `.chip` (pressable) or a `.tag` (a label), set on
  // the element beside its own class. The pill radius in a feature or the shell
  // is what is left: segmented controls, swatches and overlay captions. The
  // count may only fall, so a new chip does not grow it.
  it('does not add more feature pills', () => {
    const FEATURE_PILL_RULES_MAX = 13;
    const pills = declarations('border-radius').filter(
      ({ file, value }) =>
        (file.startsWith('features/') || file.startsWith('shell/')) &&
        value === 'var(--radius-pill)',
    );
    expect(pills.length).toBeLessThanOrEqual(FEATURE_PILL_RULES_MAX);
  });

  // A glyph-only button is `.icon-btn`. Rules that strip a button down to nothing
  // (no border, no fill, a pointer) are mostly text links, rows and tabs; the
  // count may only fall, so a new icon button does not grow it.
  it('does not add more bare-button rules', () => {
    const BARE_BUTTON_RULES_MAX = 98;
    const bare = files
      .flatMap((f) =>
        [...withoutComments(readStylesheet(f)).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
          selector: (m[1] as string).trim(),
          body: m[2] as string,
        })),
      )
      .filter(
        ({ selector, body }) =>
          !/:(hover|focus|active|disabled|not)/.test(selector) &&
          /border:\s*(none|0)\b/.test(body) &&
          /background:\s*(none|transparent)\b/.test(body) &&
          /cursor:\s*pointer/.test(body),
      );
    expect(bare.length).toBeLessThanOrEqual(BARE_BUTTON_RULES_MAX);
  });

  // base/focus.css rings anything tabbable. A control restates it only to inset
  // the ring (a negative offset, where its parent clips it) or because the global
  // rule skips it: a text field, or the track a hidden checkbox draws for.
  it('restates the focus ring only where the global one does not apply', () => {
    const rules = files
      .filter((f) => f !== 'base/focus.css')
      .flatMap((f) =>
        [
          ...withoutComments(readStylesheet(f)).matchAll(
            /([^{}]+):focus-visible([^{}]*)\{([^{}]*)\}/g,
          ),
        ]
          .filter((m) => /outline:\s*2px solid var\(--accent\)/.test(m[3] as string))
          .map((m) => ({
            f,
            selector: `${m[1]}:focus-visible${m[2]}`.trim(),
            body: m[3] as string,
          })),
      )
      .filter(
        ({ selector, body }) =>
          !/outline-offset:\s*-/.test(body) && !/input|textarea|select/.test(selector),
      );
    expect(rules.map(({ f, selector }) => `${f}: ${selector}`)).toEqual([]);
  });

  // Colours belong in tokens/color.css, where they theme; a literal in a
  // component cannot follow dark mode. A shade of a token is
  // `color-mix(in srgb, var(--token) N%, transparent)`.
  it('takes every colour from a colour token', () => {
    const literals = files
      .filter((f) => !f.startsWith('tokens/'))
      .flatMap((f) =>
        (withoutComments(readStylesheet(f)).match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? []).map(
          (c) => `${f}: ${c}`,
        ),
      );
    expect(literals).toEqual([]);
  });
});
