// lib/heldWebView.ts — every page the app shows is held to its own addresses.

import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('no WebView in the app may go wherever its page likes', () => {
  const root = resolve(__dirname, '..');
  const shown = globSync('{app,src}/**/*.tsx', { cwd: root }).flatMap((file) =>
    readFileSync(resolve(root, file), 'utf8')
      .split(/<WebView\n/)
      .slice(1)
      .map((props) => ({ file, held: props.slice(0, props.indexOf('/>')).includes('...heldTo(') })),
  );
  expect(shown.length).toBeGreaterThan(5);
  expect(shown.filter((w) => !w.held)).toEqual([]);
});
