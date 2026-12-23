import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BRIDGE_KEY_HEADER,
  bridgeHeaders,
  bridgeKeyFile,
  publishBridgeKey,
} from '../src/bridge-key.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bk-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('a relay bridge’s key', () => {
  it('is kept where its owner alone can read it, and goes to that port on loopback only', () => {
    publishBridgeKey(home, 4567, 'secret');
    expect(statSync(bridgeKeyFile(home, 4567)).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, 'run')).mode & 0o777).toBe(0o700);
    expect(bridgeHeaders('http://127.0.0.1:4567/api/x', home)).toEqual({
      [BRIDGE_KEY_HEADER]: 'secret',
    });
    expect(bridgeHeaders('ws://127.0.0.1:4568/ws', home)).toEqual({});
    expect(bridgeHeaders('https://example.com:4567/', home)).toEqual({});
  });

  it('refuses a port whose bridge has gone, so nothing is sent to whoever took it', () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    publishBridgeKey(home, 4567, 'secret');
    writeFileSync(bridgeKeyFile(home, 4567), JSON.stringify({ pid: gone, value: 'secret' }));
    expect(() => bridgeHeaders('http://127.0.0.1:4567/', home)).toThrow(/is not running/);
  });
});
