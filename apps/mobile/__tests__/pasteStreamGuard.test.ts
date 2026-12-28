// PatchPasteModule can't run under Node, so this guards its source: any app can
// fill the clipboard and label its clip an image, so the URI is checked before
// anything opens it (the rule itself is SharedUri.kt, tested on the JVM by
// SharedUriTest.kt).

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const nativeDir = resolve(__dirname, '../plugins/native');
const read = (file: string): string => readFileSync(resolve(nativeDir, file), 'utf8');
const OPENS_A_STREAM = /\.open(InputStream|FileDescriptor|AssetFileDescriptor)\(/g;

describe('PatchPaste images', () => {
  const source = read('PatchPasteModule.kt');

  it('refuses a URI naming private files before opening it', () => {
    const copy = source.slice(source.indexOf('private fun copyToCache('));
    const check = copy.indexOf('SharedUri.refusal(uri.scheme, uri.authority, privateAuthorities)');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(copy.indexOf('displayName('));
    expect(check).toBeLessThan(copy.indexOf('openInputStream('));
  });

  it('takes an image copied in Patch, and nothing from its other providers', () => {
    expect(source).toContain(
      'SharedUri.ownAuthorities(ctx) - "${ctx.packageName}.ClipboardFileProvider"',
    );
  });

  it('opens a pasted image in one place only', () => {
    expect(source.match(OPENS_A_STREAM)).toHaveLength(1);
  });
});

it('every native module that opens a content stream applies the rule', () => {
  const openers = readdirSync(nativeDir).filter((f) => read(f).match(OPENS_A_STREAM));
  expect(openers).toContain('PatchPasteModule.kt');
  expect(openers).toContain('PatchShareModule.kt');
  for (const f of openers) expect(read(f), f).toContain('SharedUri.refusal(');
});
