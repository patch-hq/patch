import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFileLogger, ignoreStreamEpipe, survivesNetworkErrors } from './stdio-guard';

test('ignoreStreamEpipe swallows EPIPE', () => {
  const s = new EventEmitter();
  ignoreStreamEpipe(s);
  assert.doesNotThrow(() =>
    s.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })),
  );
});

test('ignoreStreamEpipe rethrows other errors', () => {
  const s = new EventEmitter();
  ignoreStreamEpipe(s);
  assert.throws(() => s.emit('error', Object.assign(new Error('boom'), { code: 'EIO' })), /boom/);
});

test('createFileLogger writes every level to the file', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'log-')), 'updater.log');
  const log = createFileLogger(file);
  log.info('a');
  log.debug('b');
  log.error(new Error('c'));
  const out = readFileSync(file, 'utf8');
  assert.match(out, /info a/);
  assert.match(out, /debug b/);
  assert.match(out, /error Error: c/);
});

function installNetGuard() {
  let handler: (err: Error) => void = () => {};
  const lines: string[] = [];
  survivesNetworkErrors({ on: (_e, l) => void (handler = l) }, (l) => lines.push(l));
  return { handler: (e: Error) => handler(e), lines };
}

test('survivesNetworkErrors logs and survives a net::ERR error', () => {
  const { handler, lines } = installNetGuard();
  assert.doesNotThrow(() => handler(new Error('net::ERR_HTTP2_PROTOCOL_ERROR')));
  assert.match(lines[0] ?? '', /ERR_HTTP2_PROTOCOL_ERROR/);
});

test('survivesNetworkErrors rethrows anything else', () => {
  const { handler } = installNetGuard();
  assert.throws(() => handler(new Error('boom')), /boom/);
});
