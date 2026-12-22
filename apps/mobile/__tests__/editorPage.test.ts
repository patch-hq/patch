import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { EDITOR_PAGE, editorTheme, pageCall, parsePageMessage } from '../src/lib/editorPage';
import { EDITOR_JS } from '../vendor/editorAssets';
import { lightColors } from '../src/lib/theme';

describe('parsePageMessage', () => {
  it('accepts each message the page sends', () => {
    expect(parsePageMessage('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parsePageMessage('{"type":"dirty"}')).toEqual({ type: 'dirty' });
    expect(parsePageMessage('{"type":"text","id":2,"text":"hi"}')).toEqual({
      type: 'text',
      id: 2,
      text: 'hi',
    });
    expect(parsePageMessage('{"type":"cursor","line":1,"col":5}')).toMatchObject({ col: 5 });
  });
  it('throws, naming what arrived, for anything else', () => {
    expect(() => parsePageMessage('nope')).toThrow(/not JSON/);
    expect(() => parsePageMessage('{"type":"surprise"}')).toThrow(/unknown message/);
  });
});

describe('the page', () => {
  it('delivers a command as one call, with the completion value Android wants', () => {
    expect(pageCall({ type: 'find' })).toBe('window.__patch.receive({"type":"find"});true;');
  });
  it('carries the bundled editor and nothing from the network', () => {
    expect(EDITOR_PAGE).toContain(EDITOR_JS);
    expect(EDITOR_PAGE).not.toMatch(/<script[^>]+src=|https?:\/\/cdn/i);
  });
  it('defines every variable the editor theme reads', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../packages/editor/src/theme.ts'),
      'utf8',
    );
    const names = [...source.matchAll(/'(--cm-[a-z]+)',?\s*$/gm)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(15);
    const theme = editorTheme(lightColors) as { vars: Record<string, string> };
    expect(names.filter((n) => theme.vars[n] === undefined)).toEqual([]);
  });
});

describe('vendor/editorAssets.ts', () => {
  it('is what the page and packages/editor generate — regenerate after changing either', async () => {
    // @ts-expect-error — a plain .mjs script with no type declarations
    const gen = (await import('../scripts/gen-editor-assets.mjs')) as {
      render: () => Promise<string>;
      OUT_FILE: string;
    };
    expect(readFileSync(gen.OUT_FILE, 'utf8')).toBe(await gen.render());
  });
});
