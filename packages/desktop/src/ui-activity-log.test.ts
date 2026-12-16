import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  UiLog,
  redactUrl,
  formatLine,
  PASSWORD_WATCH_SCRIPT,
  PASSWORD_MARKER,
} from './ui-activity-log';

test('redactUrl keeps origin and path, drops query and fragment', () => {
  assert.equal(redactUrl('https://a.example/login?token=s3#x'), 'https://a.example/login');
  assert.equal(redactUrl('data:text/html,<p>hi</p>'), 'data:…');
  assert.equal(redactUrl('nonsense'), '(unparseable url)');
});

test('formatLine is one line', () => {
  assert.equal(formatLine(new Date(0), 'route', 'a\nb'), '1970-01-01T00:00:00.000Z route a b\n');
});

test('write appends and rotates to the newest .1 at the cap', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'uilog-')), 'ui.log');
  const log = new UiLog(f, 100);
  log.write('one', 'x'.repeat(120));
  assert.equal(existsSync(`${f}.1`), false);
  log.write('two');
  assert.match(readFileSync(`${f}.1`, 'utf8'), / one x+/);
  assert.match(readFileSync(f, 'utf8'), / two\n$/);
  writeFileSync(f, 'y'.repeat(200));
  log.write('three');
  assert.match(readFileSync(f, 'utf8'), / three\n$/);
  assert.equal(readFileSync(`${f}.1`, 'utf8'), 'y'.repeat(200));
});

test('rotation keeps five files in all and drops the oldest', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'uilog-')), 'ui.log');
  const log = new UiLog(f, 10);
  for (let i = 1; i <= 7; i++) log.write(`gen${i}`, 'x'.repeat(20));
  assert.match(readFileSync(f, 'utf8'), /gen7/);
  assert.match(readFileSync(`${f}.1`, 'utf8'), /gen6/);
  assert.match(readFileSync(`${f}.4`, 'utf8'), /gen3/);
  assert.equal(existsSync(`${f}.5`), false);
});

test('readSince returns only the lines at or after the time, across the rotated files', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'uilog-')), 'ui.log');
  let t = 0;
  const log = new UiLog(f, 10, () => new Date(t));
  for (const at of [1000, 2000, 3000, 4000]) {
    t = at;
    log.write(`e${at}`, 'x'.repeat(20));
  }
  assert.deepEqual(
    log
      .readSince(2000)
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split(' ')[1]),
    ['e2000', 'e3000', 'e4000'],
  );
  assert.equal(log.readSince(9000), '');
});

test('password watch script is valid JS and reports only focus state', () => {
  new Function(PASSWORD_WATCH_SCRIPT);
  assert.ok(PASSWORD_WATCH_SCRIPT.includes(PASSWORD_MARKER));
  assert.ok(!/\.value/.test(PASSWORD_WATCH_SCRIPT));
});
