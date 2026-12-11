import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const template = path.join(__dirname, '../plugins/home');
const main = path.join(__dirname, '../android/app/src/main');
const files = fs
  .readdirSync(template, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => path.relative(template, path.join(e.parentPath, e.name)));

describe('home screen: committed android/ mirrors plugins/home', () => {
  it('has template files to mirror', () => {
    expect(files.length).toBeGreaterThan(0);
  });
  it.each(files)('%s is identical', (file) => {
    expect(fs.readFileSync(path.join(main, file), 'utf8')).toBe(
      fs.readFileSync(path.join(template, file), 'utf8'),
    );
  });
  it('the manifest declares both widgets, their list service and the shortcuts', () => {
    const manifest = fs.readFileSync(path.join(main, 'AndroidManifest.xml'), 'utf8');
    for (const part of [
      'CallWidgetProvider',
      'UnreadWidgetProvider',
      'UnreadRowsService',
      '@xml/shortcuts',
    ]) {
      expect(manifest).toContain(part);
    }
  });
});
