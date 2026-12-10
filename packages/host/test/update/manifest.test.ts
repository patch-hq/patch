// What the server publishes and whether this host can trust it (spec/02 § Updating).
//
// The guarantees worth testing are the refusals: a build whose signature or digest does not
// verify is never unpacked, and an unreachable channel is never reported as "no update".

import { describe, it, expect } from 'vitest';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { verifyArtifactSignature } from '../../src/update/fetch.js';
import { checkForUpdate, compareVersions } from '../../src/update/manifest.js';
import { describeUpdateRefusal } from '../../src/update/project.js';

/** Sign a hex digest exactly as scripts/build-host.mjs does. */
function signDigest(digestHex: string): { sig: string; publicKeyB64Url: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const sig = cryptoSign(null, Buffer.from(digestHex, 'hex'), privateKey);
  return {
    sig: sig.toString('base64url'),
    publicKeyB64Url: Buffer.from(raw).toString('base64url'),
  };
}

describe('artifact signature verification', () => {
  const digest = createHash('sha256').update('the artifact bytes').digest('hex');

  it('accepts a signature made by the project signing key', () => {
    const { sig, publicKeyB64Url } = signDigest(digest);
    expect(
      verifyArtifactSignature({
        sha256Hex: digest,
        signatureB64Url: sig,
        publicKeyB64Url,
      }),
    ).toBe(true);
  });

  it('rejects a signature over DIFFERENT bytes', () => {
    const { sig, publicKeyB64Url } = signDigest(digest);
    const other = createHash('sha256').update('substituted bytes').digest('hex');
    expect(
      verifyArtifactSignature({ sha256Hex: other, signatureB64Url: sig, publicKeyB64Url }),
    ).toBe(false);
  });

  it('rejects a signature from a DIFFERENT key', () => {
    const { sig } = signDigest(digest);
    const { publicKeyB64Url: attacker } = signDigest(digest);
    expect(
      verifyArtifactSignature({
        sha256Hex: digest,
        signatureB64Url: sig,
        publicKeyB64Url: attacker,
      }),
    ).toBe(false);
  });

  it('rejects a malformed key or signature rather than throwing', () => {
    expect(
      verifyArtifactSignature({
        sha256Hex: digest,
        signatureB64Url: 'not-a-signature',
        publicKeyB64Url: 'not-a-key',
      }),
    ).toBe(false);
  });
});

describe('checkForUpdate', () => {
  const manifest = {
    version: '0.2.0',
    gitSha: 'abc',
    builtAt: '2026-08-05T00:00:00.000Z',
    signingPublicKey: 'k',
    artifacts: [{ target: 'darwin-arm64', file: 'a.tar.gz', bytes: 1, sha256: 'd', sig: 's' }],
  };
  const fetchOk = (async () =>
    new Response(JSON.stringify(manifest), { status: 200 })) as unknown as typeof fetch;

  it('reports an update when the published build is newer', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      fetchImpl: fetchOk,
    });
    expect(res).toMatchObject({ available: true, version: '0.2.0' });
  });

  it('does not report an update when the running build is the same or newer', async () => {
    for (const current of ['0.2.0', '0.3.0']) {
      const res = await checkForUpdate({
        serverUrl: 'http://s',
        currentVersion: current,
        target: 'darwin-arm64',
        fetchImpl: fetchOk,
      });
      expect(res.available).toBe(false);
      expect(res.reason).toContain('not newer');
    }
  });

  it('says WHY when this host has no artifact for its platform', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: 'linux-arm64',
      fetchImpl: fetchOk,
    });
    expect(res.available).toBe(false);
    expect(res.reason).toContain('linux-arm64');
  });

  it('a host run from source has no update target and says so', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: undefined,
      fetchImpl: fetchOk,
    });
    expect(res.available).toBe(false);
    expect(res.reason).toContain('not running from a built artifact');
  });

  it('an unreachable channel is reported as unknown, never as "no update"', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    expect(res.available).toBe(false);
    expect(res.reason).toContain('could not reach the update channel');
  });
});

describe('compareVersions', () => {
  it('orders builds numerically, not lexically', () => {
    expect(compareVersions('0.1.375', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.1.2', '0.1.10')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('returns null for a version it cannot parse rather than guessing', () => {
    expect(compareVersions('nightly', '1.0.0')).toBeNull();
  });
});

describe('a newer build with no artifact for this target yet', () => {
  const manifest = (artifacts: string[], version = '0.2.0') =>
    (async () =>
      new Response(
        JSON.stringify({
          version,
          artifacts: artifacts.map((target) => ({ target, file: `${target}.tar.gz` })),
        }),
      )) as unknown as typeof fetch;

  it('checkForUpdate flags it as awaiting the artifact, not as a plain refusal', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: 'darwin-arm64',
      fetchImpl: manifest(['linux-x64']),
    });
    expect(res.available).toBe(false);
    expect(res.awaitingArtifact).toBe(true);
    expect(res.reason).toContain('no artifact for darwin-arm64');
  });

  it('an old manifest with no artifact is NOT awaiting (nothing newer is coming)', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.2.0',
      target: 'darwin-arm64',
      fetchImpl: manifest(['linux-x64']),
    });
    expect(res.awaitingArtifact).toBeFalsy();
  });
});

describe('update path: every step is bounded, a stall is reported not awaited', () => {
  /** A fetch that never answers on its own — it only ends when its signal aborts. */
  const hangingFetch = ((_url: string, init?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })) as unknown as typeof fetch;

  it('checkForUpdate gives up on a silent update channel and says it timed out', async () => {
    const res = await checkForUpdate({
      serverUrl: 'http://s',
      currentVersion: '0.1.0',
      target: 'linux-x64',
      fetchImpl: hangingFetch,
      timeoutMs: 50,
    });
    expect(res.available).toBe(false);
    expect(res.reason).toMatch(/timed out/i);
  });
});

describe('describeUpdateRefusal', () => {
  it('turns a missing artifact into plain words with no host id or target', () => {
    const text = describeUpdateRefusal('the published build has no artifact for darwin-arm64');
    expect(text).toBe(
      "Update not ready: the new version hasn't finished building for this computer. Try again in a few minutes.",
    );
    expect(text).not.toContain('darwin');
    expect(text).not.toContain('host.update');
  });

  it('leaves other reasons readable, prefixed in plain words', () => {
    expect(describeUpdateRefusal('could not reach the update channel: boom')).toBe(
      'Update failed: could not reach the update channel: boom',
    );
  });
});
