// A name that merely STARTS with two dots (`..report.html`) is inside the chat
// folder; only a real `..` path segment escapes it.

import { describe, it, expect } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownFile, pinFile } from '../src/chatFiles.js';
import { bundleDir, saveCapture } from '../src/pads.js';

describe('dot-dot prefixed names inside the chat folder', () => {
  it("a chat's own file may be called ..report.html, and ../x.html is not one", () => {
    const base = mkdtempSync(join(tmpdir(), 'dots-'));
    const roots = { folder: join(base, 'chat'), extraRoots: [], barred: () => false };
    mkdirSync(roots.folder);
    writeFileSync(join(roots.folder, '..report.html'), '<p>a</p>');
    writeFileSync(join(base, 'x.html'), '<p>a</p>');
    expect(ownFile(roots, pinFile(roots, '..report.html')).relPath).toBe('..report.html');
    expect(() => ownFile(roots, pinFile(roots, '../x.html'))).toThrow(/inside the chat folder/);
  });

  it('bundleDir accepts a folder called ..assets and still refuses ..', () => {
    const folder = mkdtempSync(join(tmpdir(), 'bundle-'));
    mkdirSync(join(folder, '..assets'));
    writeFileSync(join(folder, '..assets', 'index.html'), '<p>a</p>');
    const roots = { folder, extraRoots: [], barred: () => false };
    expect(bundleDir(roots, '..assets').length).toBeGreaterThan(0);
    expect(() => bundleDir(roots, '..')).toThrow(/inside the chat folder/);
  });

  it('bundleDir sends nothing from outside through a link, nor a file no chat may read', () => {
    const base = mkdtempSync(join(tmpdir(), 'bundle-link-'));
    const roots = { folder: join(base, 'chat'), extraRoots: [], barred: () => false };
    mkdirSync(join(roots.folder, 'own'), { recursive: true });
    mkdirSync(join(base, 'outside'));
    writeFileSync(join(base, 'outside', 'index.html'), 'not yours');
    writeFileSync(join(roots.folder, 'own', 'index.html'), '<p>a</p>');
    symlinkSync(join(base, 'outside'), join(roots.folder, 'design'));
    symlinkSync(join(base, 'nowhere'), join(roots.folder, 'dangling'));
    // The same answer whatever is there, so a link cannot be used to ask what is on the computer.
    for (const link of ['design', 'design/index.html', 'design/none', 'dangling'])
      expect(() => bundleDir(roots, link)).toThrow(/inside the chat folder/);
    expect(() => bundleDir({ ...roots, barred: () => true }, 'own')).toThrow();
  });

  it('a capture is written in the chat folder, never through a link', () => {
    const base = mkdtempSync(join(tmpdir(), 'capture-link-'));
    const roots = { folder: join(base, 'chat'), extraRoots: [], barred: () => false };
    mkdirSync(join(roots.folder, 'captures', 'c1'), { recursive: true });
    mkdirSync(join(base, 'outside'));
    writeFileSync(join(base, 'mine.txt'), 'mine');
    symlinkSync(join(base, 'mine.txt'), join(roots.folder, 'captures', 'c1', 'page.html'));
    symlinkSync(join(base, 'outside'), join(roots.folder, 'captures', 'c2'));
    const save = (id: string) =>
      saveCapture(roots, { meta: { id }, files: [{ path: 'page.html', base64: 'bmV3' }] });
    expect(save('c1').files).toEqual([join('captures', 'c1', 'page.html')]);
    expect(readFileSync(join(roots.folder, 'captures', 'c1', 'page.html'), 'utf8')).toBe('new');
    expect(readFileSync(join(base, 'mine.txt'), 'utf8')).toBe('mine');
    expect(() => save('c2')).toThrow(/inside the chat folder/);
    const barred = { ...roots, barred: () => true };
    const files = [{ path: 'new.html', base64: 'bmV3' }];
    expect(() => saveCapture(barred, { meta: { id: 'c3' }, files })).toThrow();
    expect(existsSync(join(roots.folder, 'captures', 'c3'))).toBe(false);
    expect(readdirSync(join(base, 'outside'))).toEqual([]);
  });
});
