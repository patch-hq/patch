import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freeDownloadPath, saveDownload, systemVersionLabel } from './downloads-save';

test('a free name is the name itself, then numbered before the extension', () => {
  const taken = new Set(['/d/patch-report.zip', '/d/patch-report (2).zip']);
  assert.equal(
    freeDownloadPath('/d', 'other.zip', (p) => taken.has(p)),
    join('/d', 'other.zip'),
  );
  assert.equal(
    freeDownloadPath('/d', 'patch-report.zip', (p) => taken.has(p)),
    join('/d', 'patch-report (3).zip'),
  );
});

test('a name cannot climb out of the folder', () => {
  assert.equal(
    freeDownloadPath('/d', '../../etc/x.zip', () => false),
    join('/d', 'x.zip'),
  );
  assert.throws(() => freeDownloadPath('/d', '..', () => false));
});

test('saving writes the bytes and returns where', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-dl-'));
  const path = saveDownload(dir, 'r.zip', new Uint8Array([1, 2, 3]));
  assert.deepEqual([...readFileSync(path)], [1, 2, 3]);
  assert.notEqual(saveDownload(dir, 'r.zip', new Uint8Array([4])), path);
});

test('the OS is named as people know it', () => {
  assert.equal(systemVersionLabel('darwin', '26.3'), 'macOS 26.3');
  assert.equal(systemVersionLabel('win32', '10.0.26100'), 'Windows 10.0.26100');
});
