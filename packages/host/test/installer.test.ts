// The host installer (spec/02 § Installation, spec/10 § Host registration,
// spec/11 § Host installation).
//
// The live proof of this code is an artifact installing on a bare host; what
// is pinned here is the behaviour that is expensive to re-prove and easy to
// regress: the platform refusal, the authority notice, the unit contents, the
// named pairing failures, and the host identity.

import { readdirSync } from 'node:fs';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  generateUserKeypair,
  loadClaudeOAuth,
  verifyHostRegistration,
  writePatchStore,
} from '@patch/auth';
import {
  lstatSync,
  readlinkSync,
  symlinkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInstaller } from '../src/installer/main.js';
import { authorityNotice } from '../src/installer/firstRun.js';
import { parseArgs } from '../src/installer/args.js';
import { readBuildInfo, serviceManagerFor } from '../src/installer/artifact.js';
import {
  passThroughEnv,
  readMachineSettings,
  writeMachineSettings,
} from '../src/installer/machineSettings.js';
import { wsAddressOf } from '../src/serverAddress.js';
import type { InstallerContext } from '../src/installer/types.js';
import {
  launchdPlist,
  launchdPlistPath,
  SERVICE_LABEL,
  servicePath,
  systemdOps,
  systemdUnit,
  ServiceRegistrationError,
  type ServiceDefinition,
  type ServiceOps,
} from '../src/installer/service/index.js';
import { readDaemonKey, writeDaemonKey } from '../src/registration.js';
import { redeemPairingCode } from '../src/installer/pairing.js';
import { hostIdentityPath, loadOrCreateHostIdentity, readHostIdentity } from '../src/identity.js';
import { readRecord, updateRecord } from '../src/update/record.js';

const tmps: string[] = [];
function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmps.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const BUILD = {
  version: '9.9.9',
  gitSha: 'abc1234',
  builtAt: '2026-01-01T00:00:00.000Z',
  target: 'linux-x64',
};

/** A minimal but complete artifact directory. */
function makeArtifact(target = BUILD.target): string {
  const dir = mkTmp('patch-artifact-');
  writeFileSync(join(dir, 'build-info.json'), JSON.stringify({ ...BUILD, target }));
  writeFileSync(join(dir, 'host.mjs'), '// bundled host\n');
  writeFileSync(join(dir, 'node'), '#!/bin/sh\n');
  if (target.startsWith('darwin')) {
    const app = join(dir, 'Patch Host.app', 'Contents');
    mkdirSync(join(app, 'MacOS'), { recursive: true });
    writeFileSync(join(app, 'MacOS', 'patch-host'), '#!/bin/sh\n');
    writeFileSync(join(app, 'Info.plist'), '<string>io.github.patch-hq.host</string>\n');
  }
  writeFileSync(join(dir, 'install'), '#!/bin/sh\n');
  mkdirSync(join(dir, 'skill', 'patch-cli'), { recursive: true });
  writeFileSync(join(dir, 'skill', 'patch-cli', 'SKILL.md'), '# patch-cli\n');
  return dir;
}

/** A host that has already paired: an install on it is an update. */
function registered(home: string): void {
  mkdirSync(join(home, '.patch'), { recursive: true });
  writeDaemonKey(join(home, '.patch'), 'a-stored-daemon-key');
}

function makeCtx(over: Partial<InstallerContext> & { home: string }): InstallerContext {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: InstallerContext = {
    artifactDir: over.artifactDir ?? makeArtifact(),
    env: { HOME: over.home, PATH: '/usr/bin:/bin', ...(over.env ?? {}) },
    argv: over.argv ?? [],
    io: over.io ?? { out: (l) => out.push(l), err: (l) => err.push(l) },
    platform: over.platform ?? 'linux',
    arch: over.arch ?? 'x64',
    uid: over.uid ?? 501,
    ...(over.fetchImpl ? { fetchImpl: over.fetchImpl } : {}),
    ...(over.serviceOps ? { serviceOps: over.serviceOps } : {}),
    selfCheck: over.selfCheck ?? (async () => {}),
    // The suite provisions no sandbox: installing packages and loading an
    // AppArmor profile is the host's business, not a unit test's. The step
    // itself is covered in installer-sandbox.test.ts.
    provisionSandbox: over.provisionSandbox ?? (async () => {}),
    runStatePollMs: over.runStatePollMs ?? 1,
  };
  // Expose the captured streams for assertions.
  (ctx as unknown as { _out: string[]; _err: string[] })._out = out;
  (ctx as unknown as { _out: string[]; _err: string[] })._err = err;
  return ctx;
}
const streams = (ctx: InstallerContext): { out: string; err: string } => {
  const c = ctx as unknown as { _out: string[]; _err: string[] };
  return { out: c._out.join('\n'), err: c._err.join('\n') };
};

function recordingOps(
  runningAfterStart = true,
): ServiceOps & { registered: number; started: number } {
  const ops = {
    registered: 0,
    started: 0,
    async register(): Promise<{ unitPath: string; notes: string[] }> {
      ops.registered += 1;
      return { unitPath: '/unit/path', notes: ['registered'] };
    },
    async start(): Promise<void> {
      ops.started += 1;
    },
    async status(): Promise<string> {
      return 'active';
    },
    // The installer verifies the job is actually up rather than trusting the
    // start command's exit status — `runningAfterStart: false` is the
    // crash-looping unit that used to be reported as a successful install.
    async runState(): Promise<{ running: boolean; pid?: number; detail: string }> {
      return runningAfterStart
        ? { running: true, pid: 4242, detail: 'active (running)' }
        : { running: false, detail: 'activating (auto-restart) (Result: exit-code)' };
    },
  };
  return ops;
}

describe('the authority notice (spec/10 § The authority of a turn)', () => {
  it('names the user, the host and the home, and states the whole authority', () => {
    const text = authorityNotice('tom', 'laptop', '/Users/tom');
    expect(text).toContain('laptop');
    expect(text).toContain("tom's whole");
    expect(text).toContain('/Users/tom');
    expect(text).toContain('sudo');
    expect(text).toContain('read, change and delete any file');
    // It says triggers carry the same authority, unattended.
    expect(text).toMatch(/Triggers.*unattended/s);
  });

  it('is printed before anything is registered', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
      env: { PATCH_PAIRING_CODE: 'abc' },
      fetchImpl: (async () => new Response('{"daemonKey":"k"}')) as unknown as typeof fetch,
    });
    await runInstaller(ctx);
    const { out } = streams(ctx);
    expect(out.indexOf('what this installs')).toBeGreaterThanOrEqual(0);
    expect(out.indexOf('what this installs')).toBeLessThan(out.indexOf('installed 9.9.9'));
  });
});

describe('an artifact for the wrong platform', () => {
  it('refuses, names both sides, and writes nothing at all', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      artifactDir: makeArtifact('darwin-arm64'),
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(65);
    const { err } = streams(ctx);
    expect(err).toContain('this artifact is for darwin-arm64, but this host is linux-x64');
    expect(err).toContain('Nothing has been installed');
    expect(ops.registered).toBe(0);
    expect(() => statSync(join(home, '.patch'))).toThrow();
  });
});

describe('the service unit', () => {
  const def: ServiceDefinition = {
    nodePath: '/home/u/.patch/versions/1/node',
    programPath: '/home/u/.patch/versions/1/host.mjs',
    home: '/home/u',
    uid: 1000,
    env: { HOME: '/home/u', USER: 'u', PATCH_SERVER_URL: 'https://s' },
  };

  it('systemd: always-restart, start-at-boot, and NO working directory', () => {
    const unit = systemdUnit(def);
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit).toContain('ExecStart=/home/u/.patch/versions/1/node');
    expect(unit).not.toContain('WorkingDirectory');
    expect(unit).toContain('Environment="HOME=/home/u"');
  });

  it('launchd: the plist and its path carry the service label', () => {
    expect(launchdPlist(def)).toContain(`<key>Label</key><string>${SERVICE_LABEL}</string>`);
    expect(launchdPlistPath('/home/u')).toBe(`/home/u/Library/LaunchAgents/${SERVICE_LABEL}.plist`);
  });

  it('systemd: a restart kills only the host, so patch_watch tasks (detached children) survive it', () => {
    expect(systemdUnit(def)).toContain('KillMode=process');
  });

  it("launchd: a restart does not kill the host's detached children (patch_watch tasks)", () => {
    expect(launchdPlist(def)).toContain('<key>AbandonProcessGroup</key><true/>');
  });

  // Three starts that die, the put-back and the old build's start must all be allowed: systemd's
  // default limit is 5 starts in 10 s, and Restart=always at RestartSec=5 makes at most 3 in
  // any 10 s, so the unit is never given up on. launchd's KeepAlive throttles to one start per
  // 10 s and never gives up. Setting either here would change the limit, so neither is set.
  it('systemd: restarts every 5 s with no start limit of its own, so a put-back is never refused', () => {
    const unit = systemdUnit(def);
    expect(unit).toContain('RestartSec=5');
    expect(unit).not.toContain('StartLimit');
    expect(launchdPlist(def)).not.toContain('ThrottleInterval');
  });

  it('systemd: one child OOM-killed does not fail the unit, and the unit stays up', () => {
    const unit = systemdUnit(def);
    expect(unit).toContain('OOMPolicy=continue');
  });

  it('systemd: Environment= values escape backslash, quote and the % specifier', () => {
    const unit = systemdUnit({ ...def, env: { A: 'a\\b', B: '50%', C: 'say "hi"' } });
    expect(unit).toContain('Environment="A=a\\\\b"');
    expect(unit).toContain('Environment="B=50%%"');
    expect(unit).toContain('Environment="C=say \\"hi\\""');
  });

  it('systemd: registering removes the login file an older unit loaded', async () => {
    const home = mkTmp('patch-home-');
    const old = join(home, '.patch', 'daemon-secrets.env');
    mkdirSync(join(home, '.patch'));
    writeFileSync(old, 'CLAUDE_CODE_OAUTH_TOKEN="dummy"\n');
    // No service manager answers in a test run, so the registration itself fails.
    await expect(systemdOps.register({ ...def, home })).rejects.toThrow(ServiceRegistrationError);
    expect(existsSync(old)).toBe(false);
  });

  it('launchd: start-at-boot, always-restart, and NO working directory', () => {
    const plist = launchdPlist(def);
    expect(plist).toContain('<key>RunAtLoad</key><true/>');
    expect(plist).toContain('<key>KeepAlive</key><true/>');
    expect(plist).not.toContain('SuccessfulExit');
    expect(plist).not.toContain('WorkingDirectory');
    // An agent job inherits the invoking user; it must NOT name one.
    expect(plist).not.toContain('UserName');
  });

  it('launchd: no Background ProcessType — every chat and build inherits it', () => {
    // Background pins the host and its children to the efficiency cores with
    // throttled IO: a tsc that takes seconds took minutes.
    expect(launchdPlist(def)).not.toContain('ProcessType');
    expect(launchdPlist(def, true)).not.toContain('ProcessType');
  });

  it('launchd system host runs as the invoking user, never as root', () => {
    const plist = launchdPlist(def, true);
    expect(plist).toContain('<key>UserName</key><string>u</string>');
    expect(plist).not.toContain('WorkingDirectory');
  });

  it('a registration failure says which command failed and that nothing was started', () => {
    const e = new ServiceRegistrationError('systemctl --user enable', 'Failed to connect to bus');
    expect(e.message).toContain('systemctl --user enable');
    expect(e.message).toContain('Failed to connect to bus');
    expect(e.message).toContain('Nothing was started');
    expect(e.message).toContain('gone at the next reboot');
  });
});

describe('pairing failures are named, not lumped together', () => {
  const identity = {
    hostId: 'd1',
    ...generateUserKeypair(),
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const redeem = (status: number, body: unknown): ReturnType<typeof redeemPairingCode> =>
    redeemPairingCode({
      serverUrl: 'https://s',
      code: 'c',
      identity,
      label: 'm',
      fetchImpl: (async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch,
    });

  it('an expired code is reported as expired', async () => {
    const r = await redeem(400, { error: 'code expired', code: 'nonce_expired' });
    expect(r).toMatchObject({ ok: false, kind: 'code_expired' });
    expect((r as { message: string }).message).toContain('expired');
  });

  it('an already-used code is reported as already used', async () => {
    const r = await redeem(400, { error: 'code already used', code: 'nonce_used' });
    expect(r).toMatchObject({ ok: false, kind: 'code_used' });
    expect((r as { message: string }).message).toContain('already been used');
  });

  it('a code the server never issued is reported as unrecognised', async () => {
    const r = await redeem(400, { error: 'unknown code', code: 'nonce_unknown' });
    expect(r).toMatchObject({ ok: false, kind: 'code_unknown' });
  });

  it('a server from before the signature is reported as older than the installer', async () => {
    const r = await redeem(400, { error: 'invalid body' });
    expect((r as { message: string }).message).toContain('older than this installer');
  });

  it('an accepted code with no credential in the answer is an error', async () => {
    const r = await redeem(200, { ok: true });
    expect(r).toMatchObject({ ok: false, kind: 'server_error' });
  });

  it('an unreachable server is reported as unreachable, naming the address', async () => {
    const r = await redeemPairingCode({
      serverUrl: 'https://unreachable.invalid',
      code: 'c',
      identity,
      label: 'm',
      fetchImpl: (async () => {
        throw new Error('fetch failed');
      }) as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ ok: false, kind: 'unreachable' });
    expect((r as { message: string }).message).toContain('https://unreachable.invalid');
  });

  it('names a re-signed TLS connection instead of a bare "fetch failed"', async () => {
    const r = await redeemPairingCode({
      serverUrl: 'https://patch.example',
      code: 'c',
      identity,
      label: 'm',
      fetchImpl: (async () => {
        throw Object.assign(new Error('fetch failed'), {
          cause: Object.assign(new Error('self-signed certificate in certificate chain'), {
            code: 'SELF_SIGNED_CERT_IN_CHAIN',
          }),
        });
      }) as unknown as typeof fetch,
    });
    const message = (r as { message: string }).message;
    expect(message).toContain("re-signs secure connections with a certificate Patch doesn't trust");
    expect(message).not.toMatch(/: fetch failed$/);
  });

  it('submits the code together with this host’s public key, and mints nothing', async () => {
    let seen: unknown;
    await redeemPairingCode({
      serverUrl: 'https://s',
      code: 'the-code',
      identity,
      label: 'm',
      fetchImpl: (async (url: string, init?: RequestInit) => {
        if (String(url).includes('register/complete')) seen = JSON.parse(String(init?.body));
        return new Response('{"daemonKey":"k"}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    const registration = {
      nonce: 'the-code',
      hostId: 'd1',
      label: 'm',
      publicKey: identity.publicKey,
    };
    const { signature, ...rest } = seen as Record<string, string>;
    expect(rest).toEqual(registration);
    expect(verifyHostRegistration(registration, signature!)).toBe(true);
  });
});

describe('a host that cannot reach the server', () => {
  it('registers nothing, and says the code could not be submitted', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
      env: { PATCH_PAIRING_CODE: 'abc' },
      fetchImpl: (async () => {
        throw new Error('connect ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(75);
    expect(ops.registered).toBe(0);
    expect(ops.started).toBe(0);
    const { err } = streams(ctx);
    expect(err).toContain('the pairing code could not be submitted');
    expect(err).toContain('Nothing is registered yet');
  });

  it('with no code at all, says so and stops before starting anything', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(64);
    expect(ops.registered).toBe(0);
    expect(streams(ctx).err).toContain('no pairing code');
  });
});

describe('a host that is already registered', () => {
  it('re-uses the stored credential rather than pairing again', async () => {
    const home = mkTmp('patch-home-');
    mkdirSync(join(home, '.patch'), { recursive: true });
    writeFileSync(join(home, '.patch', 'host.key'), 'an-existing-daemon-key');
    const ops = recordingOps();
    let paired = false;
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
      fetchImpl: (async () => {
        paired = true;
        return new Response('{}', { status: 500 });
      }) as unknown as typeof fetch,
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(0);
    expect(paired).toBe(false);
    expect(ops.started).toBe(1);
    // The stored credential is untouched.
    expect(readFileSync(join(home, '.patch', 'host.key'), 'utf8')).toBe('an-existing-daemon-key');
  });
});

describe('re-running the installer WITH a code on a host already registered', () => {
  // spec/10: "Registration is per host and idempotent." This used to abort
  // 75 and tell the user to "enter a fresh code" — advice that can never work,
  // because every fresh code hits the same 409. Only the code-less re-run was
  // idempotent, so the documented recovery path was a dead end.
  it('re-uses the stored credential instead of failing with unusable advice', async () => {
    const home = mkTmp('patch-home-');
    mkdirSync(join(home, '.patch'), { recursive: true });
    writeFileSync(join(home, '.patch', 'host.key'), 'an-existing-daemon-key');
    const identity = loadOrCreateHostIdentity(join(home, '.patch'));
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
      env: { PATCH_PAIRING_CODE: 'c' },
      // 409 is the server saying "a host is already registered".
      fetchImpl: (async () =>
        new Response('a host is already registered', {
          status: 409,
        })) as unknown as typeof fetch,
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(0);
    expect(streams(ctx).err).not.toContain('Enter a fresh code');
    expect(streams(ctx).out).toContain(`already registered as ${identity.hostId}`);
    // The stored credential is untouched.
    expect(readFileSync(join(home, '.patch', 'host.key'), 'utf8')).toBe('an-existing-daemon-key');
  });
});

describe('an install whose service does not stay up', () => {
  // The regression this guards: `systemctl restart` and `launchctl kickstart`
  // both exit 0 for a unit that starts and immediately dies, so the installer
  // printed "service started" and exited 0 over a host that crash-looped
  // forever. A person was told the host was installed and working when it
  // was registered and permanently offline.
  it('reports the failure and exits non-zero rather than claiming success', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps(false);
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
      env: { PATCH_PAIRING_CODE: 'c' },
      fetchImpl: (async () =>
        new Response(JSON.stringify({ daemonKey: 'k' }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    const res = await runInstaller(ctx);
    expect(res.code).not.toBe(0);
    expect(ops.started).toBe(1);
    const err = streams(ctx).err;
    expect(err).toContain('the service was started but is not running');
    // It must not claim the host is ready to use.
    expect(streams(ctx).out).not.toContain('It appears under Settings → Hosts');
  });
});

describe('what the install puts on the host', () => {
  it('keeps relative symlinks relative, so they survive the artifact dir being deleted', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    const artifactDir = makeArtifact('linux-x64');
    mkdirSync(join(artifactDir, 'lib'), { recursive: true });
    writeFileSync(join(artifactDir, 'lib/libx.1.dylib'), 'lib');
    symlinkSync('libx.1.dylib', join(artifactDir, 'lib/libx.dylib'));
    await runInstaller(
      makeCtx({
        home,
        artifactDir,
        serviceOps: recordingOps(),
        argv: ['--non-interactive', '--server', 'https://s'],
      }),
    );
    const link = join(home, '.patch/versions/9.9.9/lib/libx.dylib');
    expect(readlinkSync(link)).toBe('libx.1.dylib');
    rmSync(artifactDir, { recursive: true, force: true });
    expect(readFileSync(link, 'utf8')).toBe('lib');
  });

  it('refuses a release with a dangling symlink and leaves `current` alone', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    const artifactDir = makeArtifact('linux-x64');
    symlinkSync('/nonexistent/libgone.dylib', join(artifactDir, 'libgone.dylib'));
    const ctx = makeCtx({
      home,
      artifactDir,
      serviceOps: recordingOps(),
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    expect((await runInstaller(ctx)).code).toBe(66);
    expect(streams(ctx).err).toMatch(/dangling symlinks/);
    expect(existsSync(join(home, '.patch/current'))).toBe(false);
    expect(existsSync(join(home, '.patch/versions/9.9.9'))).toBe(false);
  });

  it('a brand-new host gets no project folder: the person chooses one (spec/04 § Folders)', async () => {
    const home = mkTmp('patch-home-');
    const ctx = makeCtx({
      home,
      serviceOps: recordingOps(),
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    await runInstaller(ctx);
    expect(existsSync(join(home, 'My first project'))).toBe(false);
    const hostJson = join(home, '.patch', 'host.json');
    const roots = existsSync(hostJson)
      ? JSON.parse(readFileSync(hostJson, 'utf8')).folderRoots
      : undefined;
    expect(roots).toBeUndefined();
    expect(streams(ctx).out).not.toContain('first project folder');
  });

  it('replaces a legacy CLI symlink without overwriting the bundled JavaScript', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    const artifactDir = makeArtifact('linux-x64');
    mkdirSync(join(artifactDir, 'bin'), { recursive: true });
    writeFileSync(join(artifactDir, 'bin/patch.js'), '// bundled CLI');
    const launcher = join(home, '.local/bin/patch');
    mkdirSync(join(home, '.local/bin'), { recursive: true });
    symlinkSync(join(home, '.patch/current/bin/patch.js'), launcher);
    await runInstaller(
      makeCtx({
        home,
        artifactDir,
        serviceOps: recordingOps(),
        argv: ['--non-interactive', '--server', 'https://s'],
      }),
    );
    expect(readFileSync(join(home, '.patch/current/bin/patch.js'), 'utf8')).toBe('// bundled CLI');
    expect(lstatSync(launcher).isSymbolicLink()).toBe(false);
    expect(readFileSync(launcher, 'utf8')).toContain('#!/bin/sh');
  });

  it('installs under the user’s own HOME and writes the patch-cli skill there', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    await runInstaller(ctx);
    const installDir = join(home, '.patch', 'versions', '9.9.9');
    expect(readFileSync(join(installDir, 'host.mjs'), 'utf8')).toContain('bundled host');
    expect(
      readFileSync(join(home, '.claude', 'skills', 'patch-cli', 'SKILL.md'), 'utf8'),
    ).toContain('patch-cli');
  });

  it('runs the service from one stable node path, so macOS keeps a single privacy grant across versions', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    const nodes: string[] = [];
    const ops: ServiceOps = {
      async register(def) {
        nodes.push(def.nodePath);
        return { unitPath: '/u', notes: [] };
      },
      async start() {},
      async status() {
        return '';
      },
      async runState() {
        return { running: true, pid: 1, detail: 'active' };
      },
    };
    const argv = ['--non-interactive', '--server', 'https://s'];
    await runInstaller(makeCtx({ home, serviceOps: ops, argv }));
    const stable = join(home, '.patch', 'runtime', 'patch-host');
    expect(nodes[0]).toBe(stable);
    expect(readFileSync(stable, 'utf8')).toBe('#!/bin/sh\n');
    const first = statSync(stable).ino;

    // A later version carrying the same node binary leaves the file untouched.
    await runInstaller(makeCtx({ home, serviceOps: ops, argv }));
    expect(nodes[1]).toBe(stable);
    expect(statSync(stable).ino).toBe(first);
  });

  it('on macOS runs the service from a .app bundle with its own bundle id', async () => {
    const home = mkTmp('patch-home-');
    const nodes: string[] = [];
    const ops: ServiceOps = {
      async register(def) {
        nodes.push(def.nodePath);
        return { unitPath: '/u', notes: [] };
      },
      async start() {},
      async status() {
        return '';
      },
      async runState() {
        return { running: true, pid: 1, detail: 'active' };
      },
    };
    const runtime = join(home, '.patch', 'runtime');
    mkdirSync(runtime, { recursive: true });
    writeFileSync(join(home, '.patch', 'host.key'), 'an-existing-daemon-key');
    const argv = ['--non-interactive', '--server', 'https://s'];
    await runInstaller(
      makeCtx({
        home,
        serviceOps: ops,
        argv,
        artifactDir: makeArtifact('darwin-arm64'),
        platform: 'darwin',
        arch: 'arm64',
      }),
    );
    const exe = join(runtime, 'Patch Host.app', 'Contents', 'MacOS', 'patch-host');
    expect(nodes[0]).toBe(exe);
    expect(readFileSync(exe, 'utf8')).toBe('#!/bin/sh\n');
    const plist = readFileSync(join(runtime, 'Patch Host.app', 'Contents', 'Info.plist'), 'utf8');
    // The signed bundle from the artifact, copied whole, never rewritten here.
    expect(plist).toBe('<string>io.github.patch-hq.host</string>\n');
  });

  describe('an update over an existing version', () => {
    const update = async (home: string, ops: ServiceOps, env: Record<string, string> = {}) => {
      const ctx = makeCtx({
        home,
        serviceOps: ops,
        env,
        argv: ['--non-interactive', '--server', 'https://s'],
      });
      return { res: await runInstaller(ctx), ctx };
    };
    function installed(home: string): string {
      const versions = join(home, '.patch', 'versions');
      mkdirSync(join(versions, '0.0.5'), { recursive: true });
      symlinkSync(join(versions, '0.0.5'), join(home, '.patch', 'current'));
      return versions;
    }
    const currentOf = (home: string) =>
      readlinkSync(join(home, '.patch', 'current'))
        .split('/')
        .pop();

    it('writes the attempt before it flips, restarts, and does not wait to see the host stay up', async () => {
      const home = mkTmp('patch-home-');
      registered(home);
      installed(home);
      const ops = recordingOps();
      let sampled = 0;
      ops.runState = async () => {
        sampled += 1;
        return { running: false, detail: 'would not matter' };
      };
      const { res } = await update(home, ops);
      expect(res.code).toBe(0);
      expect(ops.started).toBe(1);
      expect(sampled).toBe(0);
      expect(currentOf(home)).toBe('9.9.9');
      expect(readRecord(join(home, '.patch'), () => undefined).attempt).toMatchObject({
        from: '0.0.5',
        to: '9.9.9',
        phase: 'restart',
        starts: 0,
      });
    });

    it('keeps the attempt the host that started it already wrote', async () => {
      const home = mkTmp('patch-home-');
      registered(home);
      installed(home);
      await updateRecord(
        join(home, '.patch'),
        () => undefined,
        (r) => ({
          ...r,
          attempt: {
            id: 'a1',
            from: '0.0.5',
            to: '9.9.9',
            startedAt: 7,
            phase: 'activate',
            installerPid: 3,
          },
        }),
      );
      await update(home, recordingOps(), { PATCH_UPDATE_ATTEMPT: 'a1' });
      expect(readRecord(join(home, '.patch'), () => undefined).attempt).toMatchObject({
        id: 'a1',
        startedAt: 7,
        installerPid: 3,
        phase: 'restart',
        starts: 0,
      });
    });

    it('leaves old versions for the new host to prune once it is ready', async () => {
      const home = mkTmp('patch-home-');
      registered(home);
      const versions = installed(home);
      await update(home, recordingOps());
      expect(readdirSync(versions).sort()).toEqual(['0.0.5', '9.9.9']);
    });

    it('a service manager that refuses the restart: the old version is put back and started, and why is recorded', async () => {
      const home = mkTmp('patch-home-');
      registered(home);
      const versions = installed(home);
      const ops = recordingOps();
      ops.start = async () => {
        ops.started += 1;
        if (ops.started === 1) throw new Error('systemctl: unit is masked');
      };
      const { res, ctx } = await update(home, ops);
      expect(res.code).toBe(69);
      expect(ops.started).toBe(2);
      expect(currentOf(home)).toBe('0.0.5');
      expect(readdirSync(versions)).toEqual(['0.0.5']);
      expect(streams(ctx).err).toContain('put 0.0.5 back');
      const rec = readRecord(join(home, '.patch'), () => undefined);
      expect(rec.attempt).toBeUndefined();
      expect(rec.outcome).toMatchObject({ result: 'rolled-back', code: 'service' });
    });

    it('the same version again is no attempt: nothing is put back to', async () => {
      const home = mkTmp('patch-home-');
      registered(home);
      const versions = join(home, '.patch', 'versions');
      mkdirSync(join(versions, '9.9.9'), { recursive: true });
      symlinkSync(join(versions, '9.9.9'), join(home, '.patch', 'current'));
      await update(home, recordingOps());
      expect(readRecord(join(home, '.patch'), () => undefined).attempt).toBeUndefined();
    });

    it('refuses a build whose version could name a path, before anything is written', async () => {
      const home = mkTmp('patch-home-');
      registered(home);
      const dir = makeArtifact();
      writeFileSync(
        join(dir, 'build-info.json'),
        JSON.stringify({ ...BUILD, version: '../../escape' }),
      );
      const ctx = makeCtx({
        home,
        artifactDir: dir,
        serviceOps: recordingOps(),
        argv: ['--non-interactive', '--server', 'https://s'],
      });
      await expect(runInstaller(ctx)).rejects.toThrow('not a plain version');
      expect(existsSync(join(home, '.patch', 'versions'))).toBe(false);
    });
  });

  it('rewrites a clobbered skill on the next install', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    const skill = join(home, '.claude', 'skills', 'patch-cli');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), 'clobbered');
    const ctx = makeCtx({
      home,
      serviceOps: recordingOps(),
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    await runInstaller(ctx);
    expect(readFileSync(join(skill, 'SKILL.md'), 'utf8')).toContain('patch-cli');
  });

  it('carries the host’s settings into the unit, and keeps them on a bare re-run', async () => {
    const home = mkTmp('patch-home-');
    registered(home);
    let captured: Record<string, string> = {};
    const ops: ServiceOps = {
      async register(def) {
        captured = def.env;
        return { unitPath: '/u', notes: [] };
      },
      async start() {},
      async status() {
        return '';
      },
      async runState() {
        return { running: true, pid: 1, detail: 'active' };
      },
    };
    const first = makeCtx({
      home,
      serviceOps: ops,
      env: { TZ: 'Europe/London', WHISPER_BACKEND: 'groq' },
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    await runInstaller(first);
    expect(captured['TZ']).toBe('Europe/London');
    expect(captured['VAD_BACKEND']).toBe('silero');
    // The model comes from the voice component, never from the install dir.
    expect(captured).not.toHaveProperty('VAD_MODEL_PATH');
    expect(captured['SDK_BACKEND']).toBe('real');
    // The speech engine is a setting in the app now, never carried in the unit.
    expect(captured).not.toHaveProperty('WHISPER_BACKEND');

    // A re-run with an empty environment and no flags must not lose them.
    captured = {};
    const second = makeCtx({ home, serviceOps: ops, argv: ['--non-interactive'] });
    await runInstaller(second);
    expect(captured['TZ']).toBe('Europe/London');
    expect(captured['PATCH_SERVER_URL']).toBe('https://s');
  });

  describe('a Claude login', () => {
    let home: string;
    let store: { storePath: string; env: NodeJS.ProcessEnv };
    let registeredWith: string;
    beforeEach(() => {
      home = mkTmp('patch-home-');
      registered(home);
      store = { storePath: join(home, '.patch', 'claude-oauth.json'), env: {} };
    });
    const install = async (env: NodeJS.ProcessEnv): Promise<void> => {
      const serviceOps: ServiceOps = {
        ...recordingOps(),
        async register(def) {
          registeredWith = JSON.stringify(def) + launchdPlist(def) + systemdUnit(def);
          return { unitPath: '/u', notes: [] };
        },
      };
      const argv = ['--non-interactive', '--server', 'https://s'];
      expect((await runInstaller(makeCtx({ home, serviceOps, env, argv }))).code).toBe(0);
    };
    const storedSettings = (): string => readFileSync(join(home, '.patch', 'machine.json'), 'utf8');

    it('given at install goes to the host’s own store and nowhere else', async () => {
      await install({ CLAUDE_CODE_OAUTH_TOKEN: 'dummy-login' });
      expect(loadClaudeOAuth(store).accessToken).toBe('dummy-login');
      expect(registeredWith + storedSettings()).not.toContain('dummy-login');
    });

    it('kept in the service by an earlier release is moved out on update, still signed in', async () => {
      const env = { CLAUDE_CODE_OAUTH_TOKEN: 'dummy-login' };
      writeFileSync(
        join(home, '.patch', 'machine.json'),
        JSON.stringify({ serverUrl: 'https://s', hostName: 'h', env }),
      );
      // The host that runs its own update still has the login in its environment.
      await install(env);
      expect(loadClaudeOAuth(store).accessToken).toBe('dummy-login');
      expect(registeredWith + storedSettings()).not.toContain('dummy-login');
    });

    it('someone has since signed out of stays signed out', async () => {
      writePatchStore({ accounts: [], activeAccountId: null }, store);
      await install({ CLAUDE_CODE_OAUTH_TOKEN: 'dummy-login' });
      expect(() => loadClaudeOAuth(store)).toThrow();
    });
  });
});

describe('installer plumbing', () => {
  it('parses flags and falls back to the documented env vars', () => {
    const a = parseArgs(['--server', 'https://s', '--non-interactive'], {});
    expect(a).toMatchObject({ serverUrl: 'https://s', nonInteractive: true });
    expect(() => parseArgs(['--code', 'c'], {})).toThrow('no longer taken on the command line');
    const b = parseArgs([], { PATCH_PAIRING_CODE: 'x' });
    expect(b).toMatchObject({ code: 'x' });
    expect(() => parseArgs(['--server'], {})).toThrow('--server needs a value');
    expect(() => parseArgs(['--nope'], {})).toThrow('unknown option: --nope');
  });

  it('derives the host’s WebSocket URL from the server URL', () => {
    expect(wsAddressOf('https://patch.example.com')).toBe('wss://patch.example.com/ws');
    expect(wsAddressOf('http://127.0.0.1:3000/')).toBe('ws://127.0.0.1:3000/ws');
  });

  it('knows which service manager a platform has, and refuses the rest', () => {
    expect(serviceManagerFor('darwin')).toBe('launchd');
    expect(serviceManagerFor('linux')).toBe('systemd');
    expect(() => serviceManagerFor('win32')).toThrow('unsupported platform');
  });

  it('refuses an artifact that is not stamped', () => {
    const dir = mkTmp('patch-artifact-');
    expect(() => readBuildInfo(dir)).toThrow('is missing');
    writeFileSync(join(dir, 'build-info.json'), JSON.stringify({ version: '1' }));
    expect(() => readBuildInfo(dir)).toThrow('not stamped');
  });

  it('passes only the documented host settings through', () => {
    expect(
      passThroughEnv({
        GROQ_API_KEY: 'g',
        TZ: 'Europe/London',
        SOMETHING_ELSE: 'x',
        HTTPS_PROXY: '',
      }),
    ).toEqual({ TZ: 'Europe/London' });
  });

  it('stores host settings 0600 under the user’s own patch home', () => {
    const patchHome = mkTmp('patch-home-');
    writeMachineSettings(patchHome, { serverUrl: 'https://s', env: { A: 'b' } });
    expect(readMachineSettings(patchHome)).toEqual({ serverUrl: 'https://s', env: { A: 'b' } });
    expect(statSync(join(patchHome, 'machine.json')).mode & 0o777).toBe(0o600);
    expect(readMachineSettings(mkTmp('patch-empty-'))).toEqual({});
  });
});

describe('the host’s own identity', () => {
  let patchHome: string;
  beforeEach(() => {
    patchHome = mkTmp('patch-identity-');
  });

  it('is minted once and is stable across calls', () => {
    const a = loadOrCreateHostIdentity(patchHome);
    const b = loadOrCreateHostIdentity(patchHome);
    expect(b).toEqual(a);
    expect(a.hostId).toHaveLength(26);
    expect(statSync(hostIdentityPath(patchHome)).mode & 0o777).toBe(0o600);
  });

  it('is a real keypair — the public key derives from the private one', () => {
    const a = loadOrCreateHostIdentity(patchHome);
    writeFileSync(hostIdentityPath(patchHome), JSON.stringify({ ...a, publicKey: 'AAAA' }));
    expect(() => readHostIdentity(patchHome)).toThrow('does not match');
  });

  it('a malformed identity is an error, never a silent re-mint', () => {
    writeFileSync(hostIdentityPath(patchHome), '{"hostId":"x"}');
    expect(() => readHostIdentity(patchHome)).toThrow('malformed');
    expect(readHostIdentity(mkTmp('patch-none-'))).toBeUndefined();
  });
});

describe('the shipping targets (spec/11 § Host installation)', () => {
  it('is macOS arm64 + Linux x64/arm64 — and NOT macOS x64', async () => {
    const { TARGETS } = (await import('../../../scripts/build-host.mjs')) as {
      TARGETS: { target: string }[];
    };
    expect(TARGETS.map((t) => t.target).sort()).toEqual([
      'darwin-arm64',
      'linux-arm64',
      'linux-x64',
    ]);
    // onnxruntime-node ships no darwin-x64 binary and the voice component
    // carries it, so that target's voice component cannot be built.
    expect(TARGETS.some((t) => t.target === 'darwin-x64')).toBe(false);
  });
});

describe('a host added with only a pairing code', () => {
  function pairingServer(body: Record<string, unknown>): {
    fetchImpl: typeof fetch;
    completes: () => number;
  } {
    let completes = 0;
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/register/complete')) {
        completes += 1;
      }
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    return { fetchImpl, completes: () => completes };
  }

  it('pairs once, before the service is registered', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps();
    const server = pairingServer({ daemonKey: 'k' });
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
      env: { PATCH_PAIRING_CODE: 'abc' },
      fetchImpl: server.fetchImpl,
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(0);
    // The code is single-use, so a second attempt would fail.
    expect(server.completes()).toBe(1);
    expect(readDaemonKey(join(home, '.patch'))).toBe('k');
    expect(ops.started).toBe(1);
  });

  it('paired again with a code for another server, takes that server’s credential', async () => {
    const home = mkTmp('patch-home-');
    const patchHome = join(home, '.patch');
    mkdirSync(patchHome, { recursive: true });
    writeDaemonKey(patchHome, 'old-key');
    writeMachineSettings(patchHome, { serverUrl: 'https://old', hostName: 'h' });
    const ops = recordingOps();
    const server = pairingServer({ daemonKey: 'k' });
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://new'],
      env: { PATCH_PAIRING_CODE: 'abc' },
      fetchImpl: server.fetchImpl,
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(0);
    expect(server.completes()).toBe(1);
    expect(readDaemonKey(patchHome)).toBe('k');
    expect(readMachineSettings(patchHome)).toMatchObject({ serverUrl: 'https://new' });
  });

  it('re-installed with its credential and no code, does not pair again', async () => {
    const home = mkTmp('patch-home-');
    const patchHome = join(home, '.patch');
    mkdirSync(patchHome, { recursive: true });
    writeDaemonKey(patchHome, 'key');
    writeMachineSettings(patchHome, { serverUrl: 'https://s/', hostName: 'h' });
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(0);
    expect(readDaemonKey(patchHome)).toBe('key');
  });

  it('with neither a code nor a credential, asks for a code', async () => {
    const home = mkTmp('patch-home-');
    const ops = recordingOps();
    const ctx = makeCtx({
      home,
      serviceOps: ops,
      argv: ['--non-interactive', '--server', 'https://s'],
    });
    const res = await runInstaller(ctx);
    expect(res.code).toBe(64);
    expect(ops.registered).toBe(0);
    expect(streams(ctx).err).toContain('run the command it shows');
  });
});

describe("a service's PATH", () => {
  it("is a fixed minimal one, whatever the installer's own PATH is: the host reads the user's own at run time", async () => {
    for (const installerPath of ['/opt/homebrew/bin:/usr/bin', '/somewhere/else']) {
      const home = mkTmp('patch-home-');
      registered(home);
      const envs: Record<string, string>[] = [];
      const ops = recordingOps();
      const register = ops.register.bind(ops);
      ops.register = async (def: ServiceDefinition) => {
        envs.push(def.env);
        return register(def);
      };
      await runInstaller(
        makeCtx({
          home,
          serviceOps: ops,
          env: { PATH: installerPath },
          argv: ['--non-interactive', '--server', 'https://s'],
        }),
      );
      expect(envs[0]?.['PATH']).toBe(servicePath(home));
    }
  });
});

describe('installer entry script on macOS', () => {
  it('runs the bundled runtime from inside the signed Patch Host.app, not the top-level node', () => {
    const script = readFileSync(new URL('../installer/install', import.meta.url), 'utf8');
    expect(script).toContain('NODE="$DIR/Patch Host.app/Contents/MacOS/patch-host"');
    expect(script).toContain('exec "$NODE" "$DIR/install.mjs"');
  });
});
