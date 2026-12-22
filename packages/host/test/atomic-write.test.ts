import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { writeFileAtomicSync } from '../src/atomicWrite.js';

const home = mkdtempSync(join(tmpdir(), 'patch-atomic-'));
afterEach(() => rmSync(home, { recursive: true, force: true }));

it.skipIf(process.platform === 'win32')('writes a file only its owner can read', () => {
  const path = join(home, 'state', 'file.json');
  writeFileAtomicSync(path, '{}');
  expect(readFileSync(path, 'utf8')).toBe('{}');
  expect(statSync(path).mode & 0o777).toBe(0o600);
});
