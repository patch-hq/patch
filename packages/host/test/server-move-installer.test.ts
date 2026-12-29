import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServerInstaller } from '../src/server-move/installer.js';
import { TEST_KEY, serving, sha256, signedRelease } from './update/helpers.js';

describe('the server installer keeping the keys of a move', () => {
  it("hands them on stdin to the installed release's own `key import`, against the copy's folder", async () => {
    const ran: Array<{ cmd: string; args: string[]; input?: string | undefined }> = [];
    const installer = createServerInstaller({
      base: () => 'http://old',
      version: '1.1.10',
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
      version: '1.1.10',
      exec: async () => Promise.reject(new Error('does not decrypt')),
    });
    await expect(installer.importKeys({ home: '/h', dataDir: '/h/d', keys: {} })).rejects.toThrow(
      'does not decrypt',
    );
  });

  it('runs a real command with the keys on its stdin and reports its stderr when it fails', async () => {
    const installer = createServerInstaller({ base: () => 'http://old', version: '1.1.10' });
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
    const installer = createServerInstaller({ base: () => 'http://old', version: '1.1.10' });
    await installer.importKeys({ home, dataDir: '/x', keys: { main: 'a2V5' } });
    expect(readFileSync(join(home, 'stdin'), 'utf8')).toBe('{"main":"a2V5"}');
    expect(readFileSync(join(home, 'args'), 'utf8').trim()).toBe('key import --data /x');
  });

  describe('the release it installs', () => {
    const tarball = Buffer.from('the server release');
    const files = (signedAs: Buffer, version = '1.1.10') => ({
      'patch-server.tar.gz': tarball,
      ...signedRelease({
        version,
        files: { 'patch-server.tar.gz': { bytes: signedAs.length, sha256: sha256(signedAs) } },
        hosts: [],
      }),
    });
    const prepare = (served: Record<string, Buffer>, ran: string[], asked: string[] = []) =>
      createServerInstaller({
        base: () => 'http://old',
        version: '1.1.10',
        fetchImpl: serving(served, asked),
        releasePublicKey: TEST_KEY.publicKey,
        exec: async (cmd) => {
          ran.push(cmd);
          throw new Error('stop after the check');
        },
      }).prepare({ home: mkdtempSync(join(tmpdir(), 'patch-move-home-')) });

    it('unpacks a tarball the signed manifest names', async () => {
      const ran: string[] = [];
      await expect(prepare(files(tarball), ran)).rejects.toThrow('stop after the check');
      expect(ran).toEqual(['tar']);
    });

    it('runs nothing from a tarball that is not the signed one, and never asks for a checksum file', async () => {
      const ran: string[] = [];
      const asked: string[] = [];
      await expect(prepare(files(Buffer.from('another')), ran, asked)).rejects.toThrow(
        /patch-server\.tar\.gz does not match release 1\.1\.10/,
      );
      expect(ran).toEqual([]);
      expect(asked).not.toContain('patch-server.tar.gz.sha256');
    });

    it('runs nothing from a signed release older than this host', async () => {
      const ran: string[] = [];
      await expect(prepare(files(tarball, '1.1.9'), ran)).rejects.toThrow(
        /release 1\.1\.9 is older than this host's 1\.1\.10/,
      );
      expect(ran).toEqual([]);
    });

    it('runs nothing when the old server has no signed release', async () => {
      const ran: string[] = [];
      await expect(prepare({ 'patch-server.tar.gz': tarball }, ran)).rejects.toThrow(
        /no signed release to install/,
      );
      expect(ran).toEqual([]);
    });
  });
});
