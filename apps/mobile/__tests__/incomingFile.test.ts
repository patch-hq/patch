// Any app can send a share or fill the clipboard, so a file from outside is
// opened in one place, which checks its URI first. The Kotlin can't run under
// Node, so this guards its source; the rule itself is tested on the JVM by
// IncomingFileTest.kt.

import { expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const plugins = resolve(__dirname, '../plugins');
const read = (file: string): string => readFileSync(resolve(plugins, file), 'utf8');
const OPENS_A_STREAM = /\.open\w*(InputStream|FileDescriptor)\(/g;

it('only IncomingFile opens a stream, once, and checks the URI before anything touches it', () => {
  const openers = readdirSync(plugins, { recursive: true, encoding: 'utf8' }).filter(
    (f) => f.endsWith('.kt') && read(f).match(OPENS_A_STREAM),
  );
  expect(openers).toEqual(['native/IncomingFile.kt']);

  const source = read('native/IncomingFile.kt');
  expect(source.match(OPENS_A_STREAM)).toHaveLength(1);
  const copy = source.slice(source.indexOf('fun copy('));
  expect(copy.slice(copy.indexOf('{') + 1).trimStart()).toMatch(
    /^refusal\(uri\.scheme, uri\.authority, ownAuthorities\(ctx\) - setOfNotNull\(allowedOwn\)\)\s+\?\.let \{ throw /,
  );
});

it('of Patch’s own providers, only the one holding an image copied in Patch may be pasted from', () => {
  expect(read('native/PatchPasteModule.kt')).toContain(
    'allowedOwn = "${ctx.packageName}.ClipboardFileProvider"',
  );
  expect(read('native/PatchShareModule.kt')).not.toContain('allowedOwn');
});
