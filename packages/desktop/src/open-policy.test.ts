import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openableFile } from './open-policy';

function folder(t: { after(fn: () => void): void }): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'open-policy-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function file(dir: string, name: string): string {
  const path = join(dir, name);
  writeFileSync(path, 'x');
  return path;
}

test('an inert document is opened, whatever the case of its extension', (t) => {
  const dir = folder(t);
  for (const name of ['a.png', 'b.PDF', 'c.mp3', 'd.mov', 'e.md', 'f.csv', 'g.docx', 'h.Xlsx']) {
    const path = file(dir, name);
    assert.equal(openableFile(path), path, name);
  }
});

test('anything that can run code, or is not listed, is only shown', (t) => {
  const dir = folder(t);
  const names = [
    'x.terminal',
    'x.command',
    'x.sh',
    'x.exe',
    'x.desktop',
    'x.svg',
    'x.html',
    'x.doc',
    'x.xls',
    'x.ppt',
    'x.docm',
    'x.xlsm',
    'x.pptm',
    'x.pdf.command',
    'pdf',
    '.pdf',
  ];
  for (const name of names) assert.equal(openableFile(file(dir, name)), null, name);
});

test('a directory or an app bundle is only shown, even one named like a document', (t) => {
  const dir = folder(t);
  for (const name of ['Thing.app', 'folder.pdf']) {
    mkdirSync(join(dir, name));
    assert.equal(openableFile(join(dir, name)), null, name);
  }
});

test('a link is judged by the file it points at', (t) => {
  const dir = folder(t);
  const script = file(dir, 'run.command');
  const doc = file(dir, 'real.pdf');
  symlinkSync(script, join(dir, 'innocent.pdf'));
  symlinkSync(doc, join(dir, 'shortcut'));
  assert.equal(openableFile(join(dir, 'innocent.pdf')), null);
  assert.equal(openableFile(join(dir, 'shortcut')), doc);
});
