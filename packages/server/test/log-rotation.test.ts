import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropWebhookSignatures, rotateLog } from '../src/log-rotation.js';

let home: string;
const log = (suffix = ''): string => join(home, 'logs', `server.log${suffix}`);

beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'patch-log-'))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('server.log', () => {
  it('is emptied past its limit while a writer holds it, keeping two earlier ones', () => {
    mkdirSync(join(home, 'logs'));
    const writer = openSync(log(), 'a');
    for (const line of ['first', 'second', 'third']) {
      writeSync(writer, line);
      rotateLog(home, 1);
    }
    writeSync(writer, 'now');
    closeSync(writer);
    expect(readFileSync(log(), 'utf8')).toBe('now');
    expect(readFileSync(log('.1'), 'utf8')).toBe('third');
    expect(readFileSync(log('.2'), 'utf8')).toBe('second');
    if (process.platform !== 'win32') expect(statSync(log('.1')).mode & 0o777).toBe(0o600);
  });

  it('is left alone under its limit, and a home with none gets none', () => {
    rotateLog(home, 1);
    expect(existsSync(log())).toBe(false);
    mkdirSync(join(home, 'logs'));
    appendFileSync(log(), 'short');
    rotateLog(home);
    expect(existsSync(log('.1'))).toBe(false);
  });

  it('loses the valid signatures an older server logged, and nothing else', () => {
    mkdirSync(join(home, 'logs'));
    const entry = (extra: object): string => {
      const signature = { received: 'a"b', ...extra, signedText: '{"expected":"theirs"}' };
      return `before\n${JSON.stringify({ verdict: { ok: false, signature }, msg: 'webhook: rejected' })}\nafter\n`;
    };
    for (const suffix of ['', '.1', '.2'])
      appendFileSync(log(suffix), entry({ expected: 'aGk+/w==' }));
    dropWebhookSignatures(home);
    for (const suffix of ['', '.1', '.2'])
      expect(readFileSync(log(suffix), 'utf8')).toBe(entry({}));
  });
});
