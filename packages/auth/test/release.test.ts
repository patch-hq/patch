import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error the signing script is plain JavaScript run by CI
import { sshSign } from '../../../scripts/sign-release.mjs';
import {
  RELEASE_PUBLIC_KEY,
  ReleaseRefused,
  checkReleaseFile,
  checkReleaseIsNewer,
  compareVersions,
  verifyRelease,
  verifyVoiceRelease,
} from '../src/release.js';

const sshString = (b: Buffer | string) => {
  const body = Buffer.from(b);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  return Buffer.concat([len, body]);
};

function keypair(): { privateKey: KeyObject; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const blob = Buffer.concat([sshString('ssh-ed25519'), sshString(raw)]);
  return { privateKey, publicKey: `ssh-ed25519 ${blob.toString('base64')}` };
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function release(version = '1.1.10', app?: string) {
  return Buffer.from(
    JSON.stringify({
      version,
      ...(app ? { app } : {}),
      gitSha: 'abc1234',
      builtAt: '2026-12-22T00:00:00.000Z',
      files: { 'patch-server.tar.gz': { bytes: 6, sha256: sha('server') } },
      hosts: [],
      thirdParty: {},
    }),
  );
}

describe('verifyRelease', () => {
  const key = keypair();

  it('returns the manifest when the pinned key signed these exact bytes', () => {
    const body = release();
    expect(verifyRelease(body, sshSign(body, key.privateKey), key.publicKey).version).toBe(
      '1.1.10',
    );
  });

  it('refuses a manifest changed after signing', () => {
    const sig = sshSign(release(), key.privateKey);
    expect(() => verifyRelease(release('1.1.11'), sig, key.publicKey)).toThrow(ReleaseRefused);
  });

  it('refuses a signature made by any other key, whatever key the signature itself carries', () => {
    const body = release();
    const sig = sshSign(body, keypair().privateKey);
    expect(() => verifyRelease(body, sig, key.publicKey)).toThrow(
      /not signed by the Patch release key/,
    );
  });

  it('refuses with the built-in key when none is given', () => {
    const body = release();
    expect(() => verifyRelease(body, sshSign(body, key.privateKey))).toThrow(ReleaseRefused);
  });

  it('refuses a missing, empty or malformed signature', () => {
    for (const sig of [
      '',
      'not a signature',
      '-----BEGIN SSH SIGNATURE-----\nAAAA\n-----END SSH SIGNATURE-----',
    ])
      expect(() => verifyRelease(release(), sig, key.publicKey)).toThrow(ReleaseRefused);
  });

  it('refuses a signed manifest whose version is not a release version', () => {
    const body = release('v1.1.10');
    expect(() => verifyRelease(body, sshSign(body, key.privateKey), key.publicKey)).toThrow(
      /not in a form/,
    );
  });
});

describe('checkReleaseFile', () => {
  const key = keypair();
  const body = release();
  const manifest = verifyRelease(body, sshSign(body, key.privateKey), key.publicKey);

  it('accepts the signed digest and nothing else', () => {
    expect(() => checkReleaseFile(manifest, 'patch-server.tar.gz', sha('server'))).not.toThrow();
    expect(() => checkReleaseFile(manifest, 'patch-server.tar.gz', sha('other'))).toThrow(
      /does not match release 1.1.10/,
    );
  });

  it('refuses a file the release does not name, including names every object has', () => {
    expect(() => checkReleaseFile(manifest, 'extra.tar.gz', sha('x'))).toThrow(/does not include/);
    expect(() => checkReleaseFile(manifest, 'constructor', sha('x'))).toThrow(/does not include/);
  });
});

describe('the replay stop', () => {
  const key = keypair();
  const signed = (version: string) => {
    const body = release(version);
    return verifyRelease(body, sshSign(body, key.privateKey), key.publicKey);
  };

  it('counts development builds by number, not by spelling', () => {
    expect(compareVersions('1.1.10', '1.1.9')).toBeGreaterThan(0);
    expect(compareVersions('1.1.4077', '1.1.4078')).toBeLessThan(0);
    expect(compareVersions('1.2.0', '1.1.9999')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareVersions('1.1.42', '1.1.42')).toBe(0);
  });

  it('reads nothing but a plain version', () => {
    for (const v of ['v1.1.42', 'dev-1.1.42', '1.1', '1.1.42-beta', '', '1.1.42.1'])
      expect(compareVersions(v, '1.1.1')).toBeNull();
  });

  it('lets a newer release through and refuses the same or an older one', () => {
    expect(() => checkReleaseIsNewer(signed('1.1.10'), '1.1.9')).not.toThrow();
    expect(() => checkReleaseIsNewer(signed('1.1.9'), '1.1.10')).toThrow(/not newer/);
    expect(() => checkReleaseIsNewer(signed('1.1.10'), '1.1.10')).toThrow(/not newer/);
  });

  it('refuses when the running version cannot be compared', () => {
    expect(() => checkReleaseIsNewer(signed('1.1.10'), 'unknown')).toThrow(/cannot compare/);
  });
});

describe('the built-in key', () => {
  it('is the key in release/patch-release.pub', () => {
    const file = readFileSync(join(__dirname, '../../../release/patch-release.pub'), 'utf8');
    expect(file.trim().split(/\s+/).slice(0, 2).join(' ')).toBe(RELEASE_PUBLIC_KEY);
  });
});

describe('a release of Patch Voice and one of Patch', () => {
  const key = keypair();

  it('each is taken only as itself, though one key signs both', () => {
    const patch = release('1.1.10');
    const voice = release('1.1.10', 'patch-voice');
    expect(verifyRelease(patch, sshSign(patch, key.privateKey), key.publicKey).app).toBeUndefined();
    expect(verifyVoiceRelease(voice, sshSign(voice, key.privateKey), key.publicKey).app).toBe(
      'patch-voice',
    );
    // Patch Voice's release put where Patch's is read, or the other way about.
    expect(() => verifyRelease(voice, sshSign(voice, key.privateKey), key.publicKey)).toThrow(
      /release of patch-voice, not of Patch/,
    );
    expect(() => verifyVoiceRelease(patch, sshSign(patch, key.privateKey), key.publicKey)).toThrow(
      /release of Patch, not of patch-voice/,
    );
  });

  it('another app named in a release is no more accepted than none', () => {
    const other = release('1.1.10', 'patch-tv');
    expect(() => verifyVoiceRelease(other, sshSign(other, key.privateKey), key.publicKey)).toThrow(
      ReleaseRefused,
    );
  });
});
