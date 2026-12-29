// A name that merely STARTS with two dots (`..report.html`) is inside the chat
// folder; only a real `..` path segment escapes it.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownFile, pinFile } from '../src/chatFiles.js';
import { bundleDir } from '../src/pads.js';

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
    expect(() => bundleDir(roots, 'design')).toThrow(/inside the chat folder/);
    expect(() => bundleDir({ ...roots, barred: () => true }, 'own')).toThrow();
  });
});
