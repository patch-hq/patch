import { describe, it, expect } from 'vitest';
import { CompactSign, importJWK } from 'jose';
import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';
import {
  generateUserKeypair,
  mintDaemonKey,
  mintSurfaceCredential,
  mintVoiceToken,
  verifyVoiceToken,
  VoiceTokenError,
  VOICE_TOKEN_TTL_MS,
} from '../src/index.js';
import { bytesToBase64Url } from '../src/base64url.js';
import { privateKeyBytes, publicKeyBytes } from '../src/identity.js';

const kp = generateUserKeypair();
const base = {
  privateKey: kp.privateKey,
  accountId: kp.publicKey,
  surfaceId: 'surf-1',
  sessionId: 'sess-1',
  chatId: 'chat-1',
  nowMs: 1_000_000,
  jti: 'jti-1',
};

async function signRaw(
  payload: unknown,
  header: Record<string, unknown> = { alg: 'EdDSA', typ: 'voice-session' },
  key = kp,
): Promise<string> {
  const jwk = await importJWK(
    {
      kty: 'OKP',
      crv: 'Ed25519',
      d: bytesToBase64Url(privateKeyBytes(key.privateKey)),
      x: bytesToBase64Url(publicKeyBytes(key.publicKey)),
    },
    'EdDSA',
  );
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader(header as { alg: string })
    .sign(jwk);
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(VoiceTokenError);
    return (err as VoiceTokenError).code;
  }
  throw new Error('expected rejection');
}

const goodClaims = {
  accountId: 'a',
  surfaceId: 's',
  sessionId: 'x',
  chatId: 'c',
  exp: 2_000_000,
  jti: 'j',
};

describe('voice token', () => {
  it('round-trips', async () => {
    const { token, claims } = await mintVoiceToken(base);
    expect(claims.exp).toBe(base.nowMs + VOICE_TOKEN_TTL_MS);
    expect(await verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: base.nowMs })).toEqual(
      claims,
    );
  });

  it('round-trips an agent setting and generates a jti when none is given', async () => {
    const { token, claims } = await mintVoiceToken({
      ...base,
      jti: undefined,
      agent: DEFAULT_VOICE_AGENT,
    });
    expect(claims.jti).toMatch(/^[0-9a-f]{32}$/);
    const out = await verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: base.nowMs });
    expect(out.agent).toEqual(DEFAULT_VOICE_AGENT);
  });

  it('requires typ voice-session', async () => {
    for (const header of [{ alg: 'EdDSA' }, { alg: 'EdDSA', typ: 'JWT' }]) {
      const token = await signRaw(goodClaims, header);
      const err = await verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: 1 }).catch(
        (e: unknown) => e as VoiceTokenError,
      );
      expect(err).toBeInstanceOf(VoiceTokenError);
      expect((err as VoiceTokenError).code).toBe('malformed');
      expect((err as VoiceTokenError).message).toContain('typ must be "voice-session"');
    }
  });

  it('rejects a surface credential and a daemon key', async () => {
    const surface = await mintSurfaceCredential({
      userPrivateKey: kp.privateKey,
      surfaceId: 'surf-1',
      surfaceKind: 'web',
      label: 'x',
    });
    const daemon = await mintDaemonKey({
      userPrivateKey: kp.privateKey,
      hostId: 'h',
      label: 'host',
    });
    for (const token of [surface, daemon]) {
      expect(await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token }))).toBe('malformed');
    }
  });

  it('rejects an expired token, at the boundary and after', async () => {
    const { token, claims } = await mintVoiceToken(base);
    expect(
      await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: claims.exp })),
    ).toBe('expired');
    expect(
      await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: claims.exp + 1 })),
    ).toBe('expired');
    await verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: claims.exp - 1 });
  });

  it('rejects a tampered payload', async () => {
    const { token } = await mintVoiceToken(base);
    const [h, p, s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(p!, 'base64url').toString()), chatId: 'other' }),
    ).toString('base64url');
    expect(
      await codeOf(
        verifyVoiceToken({ publicKey: kp.publicKey, token: `${h}.${forged}.${s}`, nowMs: 1 }),
      ),
    ).toBe('bad_signature');
  });

  it('rejects a token signed by another key', async () => {
    const other = generateUserKeypair();
    const { token } = await mintVoiceToken({ ...base, privateKey: other.privateKey });
    expect(
      await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: base.nowMs })),
    ).toBe('bad_signature');
  });

  it('rejects garbage as malformed', async () => {
    for (const token of ['', 'abc', 'a.b.c']) {
      expect(await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token }))).toBe('malformed');
    }
  });

  it('rejects a correctly signed payload with the wrong claim shape', async () => {
    const cases: unknown[] = [
      { ...goodClaims, chatId: undefined },
      { ...goodClaims, surfaceId: '' },
      { ...goodClaims, exp: 'soon' },
      { ...goodClaims, exp: 1.5 },
      { ...goodClaims, agent: { provider: 'nope' } },
      [],
      'text',
    ];
    for (const c of cases) {
      const token = await signRaw(c);
      expect(await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: 1 }))).toBe(
        'invalid_claims',
      );
    }
  });

  it('rejects an unknown extra claim', async () => {
    const token = await signRaw({ ...goodClaims, admin: true });
    const err = await verifyVoiceToken({ publicKey: kp.publicKey, token, nowMs: 1 }).catch(
      (e: unknown) => e as VoiceTokenError,
    );
    expect((err as VoiceTokenError).code).toBe('invalid_claims');
    expect((err as VoiceTokenError).message).toContain('unknown claim "admin"');
  });

  it('rejects a payload that is not JSON', async () => {
    const jwk = await importJWK(
      {
        kty: 'OKP',
        crv: 'Ed25519',
        d: bytesToBase64Url(privateKeyBytes(kp.privateKey)),
        x: bytesToBase64Url(publicKeyBytes(kp.publicKey)),
      },
      'EdDSA',
    );
    const token = await new CompactSign(new TextEncoder().encode('not json'))
      .setProtectedHeader({ alg: 'EdDSA', typ: 'voice-session' })
      .sign(jwk);
    expect(await codeOf(verifyVoiceToken({ publicKey: kp.publicKey, token }))).toBe('malformed');
  });
});
