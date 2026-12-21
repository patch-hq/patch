// Test-only: the app stylesheet as the browser receives it, for the tests that
// scan CSS source. `index.css` is a manifest of `@import './styles/…'` lines;
// this inlines them in order, so a scan sees every rule in cascade order.
// Never imported by app code (it reads the disk).

import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = resolve(SRC, 'index.css');
const LOCAL_IMPORT = /^@import '(\.\/[^']+\.css)';$/;

interface Segment {
  file: string;
  firstLine: number;
  lineCount: number;
}

function inline(file: string, out: string[], segments: Segment[]): void {
  const lines = readFileSync(file, 'utf8').split('\n');
  let run: string[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    segments.push({ file, firstLine: out.length, lineCount: run.length });
    out.push(...run);
    run = [];
  };
  for (const line of lines) {
    const m = LOCAL_IMPORT.exec(line.trim());
    if (m === null) {
      run.push(line);
      continue;
    }
    flush();
    inline(resolve(dirname(file), m[1] as string), out, segments);
  }
  flush();
}

function build(): { css: string; segments: Segment[] } {
  const out: string[] = [];
  const segments: Segment[] = [];
  inline(ENTRY, out, segments);
  return { css: out.join('\n'), segments };
}

let cached: ReturnType<typeof build> | null = null;

/** Every rule of the app stylesheet, in cascade order. */
export function readAppCss(): string {
  cached ??= build();
  return cached.css;
}

/** `styles/x.css:12` for a 0-based line index into `readAppCss()`. */
export function sourceOf(lineIndex: number): string {
  cached ??= build();
  for (const s of cached.segments) {
    if (lineIndex >= s.firstLine && lineIndex < s.firstLine + s.lineCount) {
      return `${relative(SRC, s.file)}:${lineIndex - s.firstLine + 1}`;
    }
  }
  return `<line ${lineIndex + 1}>`;
}

/** One stylesheet under `src/styles/`, e.g. `features/files/terminal.css`. */
export function readStylesheet(path: string): string {
  return readFileSync(resolve(SRC, 'styles', path), 'utf8');
}

let resolved: string | null = null;

/**
 * `readAppCss()` with every scale token (tokens/scale.css: type, fonts, layers;
 * the generated radii and spacing) replaced by its value, and integer `calc()`s on layers folded. For
 * tests that check what a rule resolves to — a font face, a size, a stacking
 * order — rather than which token it names. Colour tokens are left alone: they
 * differ per theme, so they have no single value to substitute.
 */
export function readAppCssResolved(): string {
  if (resolved !== null) return resolved;
  const scale = new Map<string, string>();
  const declarations = /^\s*(--[\w-]+):\s*([^;]+);/gm;
  for (const m of readStylesheet('tokens/scale.css').matchAll(declarations)) {
    scale.set(m[1] as string, (m[2] as string).trim());
  }
  for (const m of readStylesheet('tokens/tokens.generated.css').matchAll(declarations)) {
    if (/^--(radius|space)/.test(m[1] as string))
      scale.set(m[1] as string, (m[2] as string).trim());
  }
  resolved = readAppCss()
    .replace(/var\((--[\w-]+)\)/g, (whole, name: string) => scale.get(name) ?? whole)
    .replace(/calc\((\d+) ([+-]) (\d+)\)/g, (_, a: string, op: string, b: string) =>
      String(op === '+' ? Number(a) + Number(b) : Number(a) - Number(b)),
    );
  return resolved;
}

const PALETTE_BLOCK = {
  light: /^:root \{\n([\s\S]*?)\n\}/m,
  dark: /@media \(prefers-color-scheme: dark\) \{\n {2}:root \{\n([\s\S]*?)\n {2}\}/,
};

/** The body of the light or dark palette block in the generated tokens. */
export function paletteBlock(theme: 'light' | 'dark'): string {
  const m = PALETTE_BLOCK[theme].exec(readStylesheet('tokens/tokens.generated.css'));
  if (!m) throw new Error(`no ${theme} palette block in tokens.generated.css`);
  return m[1]!;
}
