import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFileLogger, ignoreStreamEpipe } from './stdio-guard';

describe('ignoreStreamEpipe', () => {
  it('swallows EPIPE', () => {
    const s = new EventEmitter();
    ignoreStreamEpipe(s);
    expect(() => s.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).not.toThrow();
  });
  it('rethrows other errors', () => {
    const s = new EventEmitter();
    ignoreStreamEpipe(s);
    expect(() => s.emit('error', Object.assign(new Error('boom'), { code: 'EIO' }))).toThrow('boom');
  });
});

describe('createFileLogger', () => {
  it('writes every level to the file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'log-')), 'updater.log');
    const log = createFileLogger(file);
    log.info('a');
    log.debug('b');
    log.error(new Error('c'));
    const out = readFileSync(file, 'utf8');
    expect(out).toContain('info a');
    expect(out).toContain('debug b');
    expect(out).toContain('error Error: c');
  });
});
