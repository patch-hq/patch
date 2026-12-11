import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServerInstaller } from '../src/server-move/installer.js';

describe('the server installer keeping the keys of a move', () => {
  it("hands them on stdin to the installed release's own `key import`, against the copy's folder", async () => {
    const ran: Array<{ cmd: string; args: string[]; input?: string | undefined }> = [];
    const installer = createServerInstaller({
      base: () => 'http://old',
      exec: async (cmd, args, input) => void ran.push({ cmd, args, input }),
    });
    await installer.importKeys({
      home: '/h/.patch-server',
      dataDir: '/h/.patch-server/data.partial',
      keys: { main: 'a2V5' },
    });
    expect(ran).toEqual([
      {
        cmd: '/h/.patch-server/current/patch-server',
        args: ['key', 'import', '--data', '/h/.patch-server/data.partial'],
        input: JSON.stringify({ main: 'a2V5' }),
      },
    ]);
  });

  it('fails the move when the import fails', async () => {
    const installer = createServerInstaller({
      base: () => 'http://old',
      exec: async () => Promise.reject(new Error('does not decrypt')),
    });
    await expect(installer.importKeys({ home: '/h', dataDir: '/h/d', keys: {} })).rejects.toThrow(
      'does not decrypt',
    );
  });

  it('runs a real command with the keys on its stdin and reports its stderr when it fails', async () => {
    const installer = createServerInstaller({ base: () => 'http://old' });
    // `current/patch-server` does not exist in a bare directory: the failure is the real spawn's.
    await expect(
      installer.importKeys({ home: '/nonexistent-home', dataDir: '/x', keys: {} }),
    ).rejects.toThrow(/ENOENT|nonexistent-home/);
  });

  it('feeds a real launcher the keys on stdin', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-key-import-'));
    mkdirSync(join(home, 'current'));
    const launcher = join(home, 'current', 'patch-server');
    writeFileSync(launcher, `#!/bin/sh\ncat > "${home}/stdin"\necho "$@" > "${home}/args"\n`);
    chmodSync(launcher, 0o755);
    const installer = createServerInstaller({ base: () => 'http://old' });
    await installer.importKeys({ home, dataDir: '/x', keys: { main: 'a2V5' } });
    expect(readFileSync(join(home, 'stdin'), 'utf8')).toBe('{"main":"a2V5"}');
    expect(readFileSync(join(home, 'args'), 'utf8').trim()).toBe('key import --data /x');
  });
});
