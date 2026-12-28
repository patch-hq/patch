// PatchShareModule can't run under Node, so this guards its source: any app can
// send the share intent, so a stream's URI is checked before anything opens it
// (the rule itself is SharedUri.kt, tested on the JVM by SharedUriTest.kt).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(__dirname, '../plugins/native/PatchShareModule.kt'), 'utf8');

describe('PatchShare streams', () => {
  it('refuses a URI naming private files before opening it', () => {
    const copy = source.slice(source.indexOf('private fun copyToCache('));
    const check = copy.indexOf(
      'SharedUri.refusal(uri.scheme, uri.authority, SharedUri.ownAuthorities(ctx))',
    );
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(copy.indexOf('resolver.getType('));
    expect(check).toBeLessThan(copy.indexOf('openInputStream('));
  });

  it('opens a shared stream in one place only', () => {
    expect(source.match(/open(InputStream|FileDescriptor|AssetFileDescriptor)\(/g)).toHaveLength(1);
  });
});
