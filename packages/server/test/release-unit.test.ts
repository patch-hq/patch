import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const RELEASE = join(__dirname, '..', 'release');

describe('server installer service unit', () => {
  it('restarts the unit after a failure or a move, but not after a clean exit or a refusal to start', () => {
    const src = readFileSync(join(RELEASE, 'install'), 'utf8');
    expect(src).toMatch(/Restart=on-failure\nRestartPreventExitStatus=78/);
    expect(src).not.toMatch(/Restart=always/);
    expect(src).toMatch(/Environment="PATCH_SERVICE_MANAGER=systemd"/);
  });
});

describe('server installer socket unit', () => {
  const src = readFileSync(join(RELEASE, 'install'), 'utf8');
  it('has a socket unit hold the port and the service require it, so a restart never closes it', () => {
    expect(src).toMatch(/cat > "\$\{SOCKET_NEW\}"/);
    expect(src).toMatch(/Requires=patch-server\.socket/);
    expect(src).toMatch(/ListenStream=\$\{LISTEN_HOST_ENV:-127\.0\.0\.1\}:\$\{PORT\}/);
  });
  it('restarts only the service for a release, and the socket only when its address changed', () => {
    expect(src).toMatch(/\$\{SYSTEMCTL\} restart patch-server\n/);
    expect(src).toMatch(/elif \[ "\$\{SOCKET_CHANGED\}" = 1 \]/);
  });
});

describe.skipIf(process.platform !== 'darwin')('server installer --no-start on a Mac', () => {
  it('prepares the release and a launchd agent that restarts only after a failure, and starts nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'patch-install-'));
    try {
      const rel = join(root, 'release');
      mkdirSync(join(rel, 'server', 'dist'), { recursive: true });
      mkdirSync(join(rel, 'web'));
      writeFileSync(join(rel, 'server', 'dist', 'index.js'), '');
      writeFileSync(join(rel, 'web', 'index.html'), '');
      // The installer asks the release whether it can run here before it does anything.
      writeFileSync(join(rel, 'patch-server'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(rel, 'build-info.json'), JSON.stringify({ release: 'r1', gitSha: 'abc' }));
      cpSync(join(RELEASE, 'server.env.example'), join(rel, 'server.env.example'));
      cpSync(join(RELEASE, 'install'), join(rel, 'install'));
      const home = join(root, 'home');
      const run = (...args: string[]) =>
        execFileSync('sh', [join(rel, 'install'), '--home', home, ...args], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
      expect(() => run()).toThrow(/only prepares one/);
      run('--no-start');
      const plist = readFileSync(join(home, 'agent.plist'), 'utf8');
      expect(plist).toContain('<key>SuccessfulExit</key><false/>');
      expect(plist).toContain('<key>PATCH_SERVICE_MANAGER</key><string>launchd</string>');
      expect(existsSync(join(home, 'current'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
