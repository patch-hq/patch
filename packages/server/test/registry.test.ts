import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  writeFileSync,
  readFileSync,
  statSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair } from '@patch/auth';
import { PushTokenDeadError, Registry } from '../src/registry.js';

// Deterministic keypairs for assertions on the (server-generated) account key.
const KP_A = generateUserKeypair(() => new Uint8Array(32).fill(1));
const KP_B = generateUserKeypair(() => new Uint8Array(32).fill(2));

describe('Registry', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-registry-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes and re-reads atomically (no temp file left behind)', () => {
    const r1 = Registry.load(dir);
    r1.bootstrapAccount({ keypair: KP_A, nowMs: 1000 });
    r1.upsertSurface({
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1000,
    });

    // Atomic: no .tmp.* file left after a successful flush.
    const stragglers = readdirSync(dir).filter((f) => f.includes('.tmp.'));
    expect(stragglers).toEqual([]);
    expect(existsSync(join(dir, 'registry.json'))).toBe(true);

    // Reload from disk; expect identical state — including the persisted private
    // key (server-internal, read only via getAccountPrivateKey).
    const r2 = Registry.load(dir);
    expect(r2.getAccount()?.userPublicKey).toBe(KP_A.publicKey);
    expect(r2.getAccountPrivateKey()).toBe(KP_A.privateKey);
    expect(r2.listSurfaces()).toHaveLength(1);
    expect(r2.listSurfaces()[0]?.surfaceId).toBe('srf-1');
  });

  it('writes registry.json owner-only (0600) on every flush, not just at create', () => {
    // registry.json holds daemonKeys (the credential hosts authenticate
    // with) and the account private key. spec/10-auth keeps credential stores
    // owner-only. The write is tmp-then-rename, so the mode must be set on the
    // tmp file — chmod'ing the destination afterwards would not survive the
    // NEXT flush, which is exactly the regression this asserts against.
    const path = join(dir, 'registry.json');
    const r = Registry.load(dir);
    expect(statSync(path).mode & 0o777).toBe(0o600);

    // Loosen it by hand, then flush again: the writer must restore 0600.
    chmodSync(path, 0o644);
    r.bootstrapAccount({ keypair: KP_A, nowMs: 1000 });
    expect(statSync(path).mode & 0o777).toBe(0o600);

    chmodSync(path, 0o644);
    r.upsertSurface({ surfaceId: 'srf-mode', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('commit-before-act: durable write completes (fsync+rename) before upsertSurface returns (Fix 5)', () => {
    // Fix 5 (TB1): the registry write is the durable commit that must land on
    // disk BEFORE any dependent broadcast/response (e.g. pair/complete emits
    // the credential + admits the surface only after this returns). flush()
    // does writeFileSync(temp) → fsync → rename synchronously, so by the time
    // upsertSurface() returns the renamed file MUST already contain the record
    // and NO temp straggler may remain (rename completed).
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A, nowMs: 1000 });

    const path = join(dir, 'registry.json');
    r.upsertSurface({
      surfaceId: 'srf-ordered',
      surfaceKind: 'mobile',
      label: 'pixel',
      issuedAt: 2000,
    });

    // Read the file fresh off disk (independent of the in-memory state) — the
    // durable commit is observable the instant the synchronous call returns.
    const onDisk = JSON.parse(readFileSync(path, 'utf8')) as {
      surfaces: { surfaceId: string }[];
    };
    expect(onDisk.surfaces.some((s) => s.surfaceId === 'srf-ordered')).toBe(true);

    // rename completed atomically — no half-written temp file is observable.
    const stragglers = readdirSync(dir).filter((f) => f.includes('.tmp.'));
    expect(stragglers).toEqual([]);
  });

  it('bootstrapAccount is single-shot: a second call throws (server is the authority)', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount({ keypair: KP_A });
    expect(account.accountId).toBe(KP_A.publicKey);
    // No second account may be bootstrapped — even with the same key.
    expect(() => r.bootstrapAccount({ keypair: KP_A })).toThrowError(/already bootstrapped/);
    expect(() => r.bootstrapAccount({ keypair: KP_B })).toThrowError(/already bootstrapped/);
  });

  it('server-generated bootstrap mints a keypair when none is injected', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount();
    expect(account.userPublicKey.length).toBeGreaterThan(0);
    expect(account.accountId).toBe(account.userPublicKey);
    // The private key is held server-side and re-derives the public key.
    const priv = r.getAccountPrivateKey();
    expect(priv).not.toBeNull();
    // getAccount() must NOT expose the private key.
    expect(JSON.stringify(r.getAccount())).not.toContain(priv as string);
  });

  it('revoke + isRevoked round-trip for a surface', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'x', issuedAt: 1 });
    expect(r.isSurfaceRevoked('srf-1')).toBe(false);
    r.revokeSurface('srf-1');
    expect(r.isSurfaceRevoked('srf-1')).toBe(true);
    // Persisted across reload.
    expect(Registry.load(dir).isSurfaceRevoked('srf-1')).toBe(true);
  });

  it('revoking an id nobody holds changes nothing and says so', () => {
    const r = Registry.load(dir);
    expect(r.revokeSurface('does-not-exist')).toBe(false);
    expect(r.revokeHost('does-not-exist')).toBe(false);
  });

  it('a host and a surface of the same id are revoked separately', () => {
    const r = Registry.load(dir);
    r.upsertSurface({ surfaceId: 'same-id', surfaceKind: 'web', label: 'w', issuedAt: 1 });
    r.setDaemonKey({ hostId: 'same-id', publicKey: 'k', issuedAt: 1 });
    expect(r.revokeHost('same-id')).toBe(true);
    expect(r.isHostRevoked('same-id')).toBe(true);
    expect(r.isSurfaceRevoked('same-id')).toBe(false);
  });

  it('stands behind a credential only when it matches a live row', () => {
    const r = Registry.load(dir);
    expect(r.surfaceCredentialRefusal({ surface_id: 'never-paired', iat: 100 })).toBe('unknown');
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'w', issuedAt: 100 });
    expect(r.surfaceCredentialRefusal({ surface_id: 'srf-1', iat: 50 })).toBeNull();
    r.revokeSurface('srf-1');
    expect(r.surfaceCredentialRefusal({ surface_id: 'srf-1', iat: 100 })).toBe('revoked');
  });

  it('pairing a device again ends the credentials of its earlier pairing', () => {
    const r = Registry.load(dir);
    r.pairSurface({ surfaceId: 'srf-1', surfaceKind: 'mobile', label: 'p', issuedAt: 100 });
    r.recordSurfaceKey('srf-1', 'key-a');
    r.pairSurface({ surfaceId: 'srf-1', surfaceKind: 'mobile', label: 'p', issuedAt: 200 });
    const again = Registry.load(dir);
    expect(again.surfaceCredentialRefusal({ surface_id: 'srf-1', iat: 100 })).toBe('superseded');
    expect(again.surfaceCredentialRefusal({ surface_id: 'srf-1', iat: 200 })).toBeNull();
    expect(again.surfaceKeyAllows('srf-1', 'key-b')).toBe(true);
  });

  it('a surface that has proved a key takes no other, and keeps it across a re-issue', () => {
    const r = Registry.load(dir);
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'w', issuedAt: 100 });
    expect(r.surfaceKeyAllows('srf-1', 'key-a')).toBe(true);
    r.recordSurfaceKey('srf-1', 'key-a');
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'w', issuedAt: 150 });
    expect(r.surfaceKeyAllows('srf-1', 'key-a')).toBe(true);
    expect(r.surfaceKeyAllows('srf-1', 'key-b')).toBe(false);
  });

  it('hydration preserves an existing non-null account across reloads', () => {
    const r1 = Registry.load(dir);
    const account = r1.bootstrapAccount({ keypair: KP_A, nowMs: 5000 });
    expect(account.userPublicKey).toBe(KP_A.publicKey);
    // Simulate a process restart (docker stop/start) — re-load the same dir.
    const r2 = Registry.load(dir);
    expect(r2.getAccount()).not.toBeNull();
    expect(r2.getAccount()?.userPublicKey).toBe(KP_A.publicKey);
    expect(r2.getAccount()?.createdAt).toBe(5000);
    expect(r2.getAccountPrivateKey()).toBe(KP_A.privateKey);
  });

  it('rejects malformed registry.json on load', () => {
    const path = join(dir, 'registry.json');
    writeFileSync(path, '{"version":99,"account":null}', 'utf8');
    expect(() => Registry.load(dir)).toThrow();
  });

  it('upsertSurface updates an existing surface in place (does not duplicate)', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'first', issuedAt: 1 });
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'mobile', label: 'second', issuedAt: 2 });
    expect(r.listSurfaces()).toHaveLength(1);
    expect(r.getSurface('srf-1')).toEqual({
      surfaceId: 'srf-1',
      surfaceKind: 'mobile',
      label: 'second',
      issuedAt: 2,
    });
  });

  it('a host key minted before the host was registered again is superseded, so an old key does not come back to life', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.setDaemonKey({ hostId: 'daemon-1', publicKey: KP_A.publicKey, issuedAt: 1000 });
    expect(r.isDaemonKeySuperseded('daemon-1', 1000)).toBe(false);
    r.removeHost('daemon-1');
    r.setDaemonKey({ hostId: 'daemon-1', publicKey: KP_A.publicKey, issuedAt: 2000 });
    // Registered again: the key from the first registration (iat 1000) must not work.
    expect(r.isHostRevoked('daemon-1')).toBe(false);
    expect(r.isDaemonKeySuperseded('daemon-1', 1000)).toBe(true);
    expect(r.isDaemonKeySuperseded('daemon-1', 2000)).toBe(false);
    // A record written in milliseconds (mint-daemon-key) is read as seconds.
    r.setDaemonKey({
      hostId: 'daemon-ms',
      publicKey: KP_A.publicKey,
      issuedAt: 1_700_000_000_500,
    });
    expect(r.isDaemonKeySuperseded('daemon-ms', 1_700_000_000)).toBe(false);
    expect(r.isDaemonKeySuperseded('daemon-ms', 1_600_000_000)).toBe(true);
    // An id the registry has never seen supersedes nothing (the caller refuses it as unknown).
    expect(r.isDaemonKeySuperseded('nobody', 1)).toBe(false);
  });

  it('revoke + isRevoked round-trip for a host key', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.setDaemonKey({ hostId: 'daemon-1', publicKey: KP_A.publicKey, issuedAt: 1 });
    expect(r.isHostRevoked('daemon-1')).toBe(false);
    r.revokeHost('daemon-1');
    expect(r.isHostRevoked('daemon-1')).toBe(true);
    // The registry holds a key PER HOST, so the record is read by id.
    expect(r.getDaemonKey('daemon-1')?.revoked).toBe(true);
  });

  it('removeHost tombstones the host (revoked) and drops it from the roster', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.setDaemonKey({ hostId: 'daemon-1', publicKey: KP_A.publicKey, issuedAt: 1 });
    r.setDaemonKey({ hostId: 'daemon-2', publicKey: KP_A.publicKey, issuedAt: 1 });
    r.removeHost('daemon-2');
    expect(r.isHostRevoked('daemon-2')).toBe(true);
    expect(r.registeredHostIds()).toEqual(['daemon-1']);
    // Durable: a reload agrees.
    const reloaded = Registry.load(dir);
    expect(reloaded.registeredHostIds()).toEqual(['daemon-1']);
    // Removing it again, or a host never registered, is refused naming it.
    expect(() => r.removeHost('daemon-2')).toThrow(/daemon-2/);
    expect(() => r.removeHost('nope')).toThrow(/nope/);
    // Pairing the host again brings it back.
    r.setDaemonKey({ hostId: 'daemon-2', publicKey: KP_A.publicKey, issuedAt: 2 });
    expect(r.registeredHostIds()).toEqual(['daemon-1', 'daemon-2']);
  });

  it('loads a registry file that still carries the Manager home keys, and drops them', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.setDaemonKey({ hostId: 'daemon-1', publicKey: KP_A.publicKey, issuedAt: 1 });
    const file = join(dir, 'registry.json');
    const old = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(
      file,
      JSON.stringify({
        ...old,
        managerHostId: 'daemon-1',
        managerHandover: { hostId: 'daemon-1', epoch: 1 },
      }),
    );
    const reloaded = Registry.load(dir);
    expect(reloaded.registeredHostIds()).toEqual(['daemon-1']);
    expect(reloaded.snapshot()).not.toHaveProperty('managerHostId');
  });

  it('an id nobody holds is not revoked', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    expect(r.isSurfaceRevoked('nobody-knows-this-id')).toBe(false);
  });

  it('registerPushToken updates an existing surface token in place (one per surface)', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount({ keypair: KP_A });
    r.registerPushToken({
      surfaceId: 'srf-1',
      accountId: account.accountId,
      token: 'tok-old',
      registeredAt: 1,
    });
    r.registerPushToken({
      surfaceId: 'srf-1',
      accountId: account.accountId,
      token: 'tok-new',
      registeredAt: 2,
    });
    expect(r.listPushTokens(account.accountId)).toEqual(['tok-new']);
  });

  it('lists a push token once even when two surfaces registered it', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount({ keypair: KP_A });
    for (const surfaceId of ['old-install', 're-paired']) {
      r.registerPushToken({
        surfaceId,
        accountId: account.accountId,
        token: 'ExponentPushToken[same-phone]',
        registeredAt: 1,
      });
    }
    expect(r.listPushTokens(account.accountId)).toEqual(['ExponentPushToken[same-phone]']);
  });

  it('setHostName stores the trimmed name', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A });
    r.setDaemonKey({ hostId: 'd1', publicKey: KP_A.publicKey, issuedAt: 1 });
    r.setHostName('d1', '  box  ');
    expect(r.hostName('d1')).toBe('box');
  });

  describe('markPushDead', () => {
    const setup = () => {
      const r = Registry.load(dir);
      const account = r.bootstrapAccount({ keypair: KP_A });
      for (const id of ['srf-1', 'srf-2'])
        r.upsertSurface({ surfaceId: id, surfaceKind: 'mobile', label: id, issuedAt: 1 });
      r.registerPushToken({
        surfaceId: 'srf-1',
        accountId: account.accountId,
        token: 'tok-dead',
        registeredAt: 1,
      });
      r.registerPushToken({
        surfaceId: 'srf-2',
        accountId: account.accountId,
        token: 'tok-alive',
        registeredAt: 2,
      });
      return { r, account };
    };

    it('is a no-op for an empty list or a token nobody holds', () => {
      const { r, account } = setup();
      expect(r.markPushDead([], 5)).toBe(0);
      expect(r.markPushDead([{ token: 'tok-nope', reason: 'x' }], 5)).toBe(0);
      expect(r.listPushTokens(account.accountId)).toEqual(['tok-dead', 'tok-alive']);
    });

    it('removes the token and marks its surface with the reason and time', () => {
      const { r, account } = setup();
      expect(r.markPushDead([{ token: 'tok-dead', reason: 'DeviceNotRegistered' }], 9)).toBe(1);
      expect(r.listPushTokens(account.accountId)).toEqual(['tok-alive']);
      expect(r.getSurface('srf-1')?.pushDead).toEqual({
        token: 'tok-dead',
        reason: 'DeviceNotRegistered',
        at: 9,
      });
      expect(r.getSurface('srf-2')?.pushDead).toBeUndefined();
    });

    it('refuses the same dead token again, and accepts a new one and clears the mark', () => {
      const { r, account } = setup();
      r.markPushDead([{ token: 'tok-dead', reason: 'DeviceNotRegistered' }], 9);
      const again = {
        surfaceId: 'srf-1',
        accountId: account.accountId,
        token: 'tok-dead',
        registeredAt: 10,
      };
      expect(() => r.registerPushToken(again)).toThrow(PushTokenDeadError);
      expect(r.listPushTokens(account.accountId)).toEqual(['tok-alive']);
      r.registerPushToken({ ...again, token: 'tok-new' });
      expect(r.getSurface('srf-1')?.pushDead).toBeUndefined();
      expect(r.listPushTokens(account.accountId)).toEqual(['tok-alive', 'tok-new']);
    });

    it('keeps the mark across a restart', () => {
      const { r } = setup();
      r.markPushDead([{ token: 'tok-dead', reason: 'InvalidCredentials' }], 9);
      expect(Registry.load(dir).getSurface('srf-1')?.pushDead?.reason).toBe('InvalidCredentials');
    });
  });

  it('revoking a surface removes its push token', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount({ keypair: KP_A });
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'mobile', label: 'p', issuedAt: 1 });
    r.registerPushToken({
      surfaceId: 'srf-1',
      accountId: account.accountId,
      token: 'tok',
      registeredAt: 1,
    });
    r.revokeSurface('srf-1');
    expect(Registry.load(dir).snapshot().pushTokens ?? []).toEqual([]);
  });

  it('setProjectFolders updates an existing record in place (replaces, not appends)', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount({ keypair: KP_A });
    r.setProjectFolders(account.accountId, ['/a'], 1);
    r.setProjectFolders(account.accountId, ['/b', '/c'], 2);
    expect(r.getProjectFolders(account.accountId)).toEqual(['/b', '/c']);
  });

  it('getAccount()/getAccountPrivateKey() are null before any bootstrap', () => {
    const r = Registry.load(dir);
    expect(r.getAccount()).toBeNull();
    expect(r.getAccountPrivateKey()).toBeNull();
  });

  it('getProjectFolders returns [] for a registry that never set any + for an unknown account', () => {
    const r = Registry.load(dir);
    const account = r.bootstrapAccount({ keypair: KP_A });
    expect(r.getProjectFolders(account.accountId)).toEqual([]);
    r.setProjectFolders(account.accountId, ['/a'], 1);
    expect(r.getProjectFolders('some-other-account')).toEqual([]);
  });

  it('snapshot() returns a deep clone (mutating it never affects registry state)', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: KP_A, nowMs: 1000 });
    r.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'x', issuedAt: 1 });
    const snap = r.snapshot();
    expect(snap.account?.accountId).toBe(KP_A.publicKey);
    expect(snap.surfaces).toHaveLength(1);
    snap.surfaces.push({ surfaceId: 'injected', surfaceKind: 'web', label: 'x', issuedAt: 1 });
    expect(r.listSurfaces()).toHaveLength(1);
  });
});

describe('hosts that never report in', () => {
  const rec = (hostId: string, issuedAt: number) => ({
    hostId,
    publicKey: 'pk',
    issuedAt,
    reported: false,
  });

  it('are not listed until they report, then are', async () => {
    const { Registry } = await import('../src/registry.js');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const reg = Registry.load(mkdtempSync(join(tmpdir(), 'reg-')));
    reg.setDaemonKey(rec('h1', 1000));
    expect(reg.listedHostIds()).toEqual([]);
    expect(reg.registeredHostIds()).toEqual(['h1']);
    reg.markHostReported('h1', 'Name');
    expect(reg.listedHostIds()).toEqual(['h1']);
  });

  it('are removed after the TTL, reported ones are kept', async () => {
    const { Registry, UNREPORTED_HOST_TTL_MS } = await import('../src/registry.js');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const reg = Registry.load(mkdtempSync(join(tmpdir(), 'reg-')));
    reg.setDaemonKey(rec('ghost', 1000));
    reg.setDaemonKey(rec('real', 1000));
    reg.markHostReported('real', 'Name');
    const now = 1000 * 1000 + UNREPORTED_HOST_TTL_MS + 1;
    expect(reg.expireUnreportedHosts(now - 5000, UNREPORTED_HOST_TTL_MS)).toEqual([]);
    expect(reg.expireUnreportedHosts(now, UNREPORTED_HOST_TTL_MS)).toEqual(['ghost']);
    expect(reg.registeredHostIds()).toEqual(['real']);
  });

  it('a re-pair of a reported host keeps it reported', async () => {
    const { Registry } = await import('../src/registry.js');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const reg = Registry.load(mkdtempSync(join(tmpdir(), 'reg-')));
    reg.setDaemonKey(rec('h', 1000));
    reg.markHostReported('h', 'Name');
    reg.setDaemonKey(rec('h', 2000));
    expect(reg.listedHostIds()).toEqual(['h']);
  });

  it('a host keeps the name it last reported across a restart, until it is renamed', async () => {
    const { Registry } = await import('../src/registry.js');
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'reg-'));
    const reg = Registry.load(dir);
    reg.setDaemonKey(rec('h', 1000));
    reg.markHostReported('h', 'studio');
    expect(Registry.load(dir).hostName('h')).toBe('studio');
    reg.setHostName('h', 'Studio Mac');
    reg.markHostReported('h', 'studio-2');
    expect(Registry.load(dir).hostName('h')).toBe('Studio Mac');
  });
});
