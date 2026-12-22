// Voice session token: an EdDSA JWT signed with the account key and verified
// with the account public key. `exp` is in milliseconds (the JWT-standard
// seconds `exp` is deliberately not used), so verification is done here rather
// than by jose's jwtVerify, which would read it as seconds.

import { CompactSign, compactVerify, importJWK } from 'jose';
import { randomBytes } from 'node:crypto';
import { VoiceAgentSetting } from '@patch/wire/audio';
import { loadUserIdentity, privateKeyBytes, publicKeyBytes } from './identity.js';
import { bytesToBase64Url } from './base64url.js';

export const VOICE_TOKEN_TYP = 'voice-session';
export const VOICE_TOKEN_TTL_MS = 5 * 60_000;

export interface VoiceTokenClaims {
  accountId: string;
  surfaceId: string;
  sessionId: string;
  /** The chat the token was minted for; the host rejects a session_start for any other. */
  chatId: string;
  /** ms since epoch. */
  exp: number;
  /** Random identifier; the verifying host enforces one-shot use. */
  jti: string;
  /** Voice agent setup for this one session, instead of the account's. */
  agent?: VoiceAgentSetting;
  /**
   * The surface is one anyone nearby can speak into (a voice device, a screen): the host judges
   * who is speaking (spec/16 § Who is speaking). Minted only for a host on protocol 21 or later,
   * which is the first that reads it.
   */
  shared?: true;
}

export type VoiceTokenErrorCode = 'malformed' | 'bad_signature' | 'expired' | 'invalid_claims';

export class VoiceTokenError extends Error {
  constructor(
    public readonly code: VoiceTokenErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VoiceTokenError';
  }
}

export interface MintVoiceTokenOptions {
  privateKey: string;
  accountId: string;
  surfaceId: string;
  sessionId: string;
  chatId: string;
  agent?: VoiceAgentSetting;
  shared?: true;
  nowMs?: number;
  jti?: string;
  ttlMs?: number;
}

export interface VerifyVoiceTokenOptions {
  publicKey: string;
  token: string;
  nowMs?: number;
}

export async function mintVoiceToken(
  opts: MintVoiceTokenOptions,
): Promise<{ token: string; claims: VoiceTokenClaims }> {
  const { publicKey } = loadUserIdentity(opts.privateKey);
  const key = await importJWK(
    {
      kty: 'OKP',
      crv: 'Ed25519',
      d: bytesToBase64Url(privateKeyBytes(opts.privateKey)),
      x: bytesToBase64Url(publicKeyBytes(publicKey)),
    },
    'EdDSA',
  );
  const claims: VoiceTokenClaims = {
    accountId: opts.accountId,
    surfaceId: opts.surfaceId,
    sessionId: opts.sessionId,
    chatId: opts.chatId,
    exp: (opts.nowMs ?? Date.now()) + (opts.ttlMs ?? VOICE_TOKEN_TTL_MS),
    jti: opts.jti ?? randomBytes(16).toString('hex'),
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(opts.shared ? { shared: true as const } : {}),
  };
  const token = await new CompactSign(new TextEncoder().encode(JSON.stringify(claims)))
    .setProtectedHeader({ alg: 'EdDSA', typ: VOICE_TOKEN_TYP })
    .sign(key);
  return { token, claims };
}

export async function verifyVoiceToken(opts: VerifyVoiceTokenOptions): Promise<VoiceTokenClaims> {
  const key = await importJWK(
    { kty: 'OKP', crv: 'Ed25519', x: bytesToBase64Url(publicKeyBytes(opts.publicKey)) },
    'EdDSA',
  );

  let payload: Uint8Array;
  let typ: unknown;
  try {
    const result = await compactVerify(opts.token, key, { algorithms: ['EdDSA'] });
    payload = result.payload;
    typ = result.protectedHeader.typ;
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'JWSSignatureVerificationFailed') {
      throw new VoiceTokenError('bad_signature', 'voice token: signature does not verify');
    }
    throw new VoiceTokenError('malformed', `voice token: ${(err as Error).message}`);
  }

  if (typ !== VOICE_TOKEN_TYP) {
    throw new VoiceTokenError(
      'malformed',
      `voice token: header typ must be "${VOICE_TOKEN_TYP}", got ${JSON.stringify(typ)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    throw new VoiceTokenError('malformed', 'voice token: payload is not JSON');
  }
  const claims = parseClaims(parsed);

  if (claims.exp <= (opts.nowMs ?? Date.now())) {
    throw new VoiceTokenError('expired', 'voice token: expired');
  }
  return claims;
}

const CLAIM_KEYS = new Set([
  'accountId',
  'surfaceId',
  'sessionId',
  'chatId',
  'exp',
  'jti',
  'agent',
  'shared',
]);

function parseClaims(value: unknown): VoiceTokenClaims {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new VoiceTokenError('invalid_claims', 'voice token: claims are not an object');
  }
  const raw = value as Record<string, unknown>;
  for (const k of Object.keys(raw)) {
    if (!CLAIM_KEYS.has(k)) {
      throw new VoiceTokenError('invalid_claims', `voice token: unknown claim "${k}"`);
    }
  }
  const str = (k: string): string => {
    const v = raw[k];
    if (typeof v !== 'string' || v.length === 0) {
      throw new VoiceTokenError(
        'invalid_claims',
        `voice token: claim "${k}" must be a non-empty string`,
      );
    }
    return v;
  };
  const exp = raw['exp'];
  if (typeof exp !== 'number' || !Number.isInteger(exp) || exp <= 0) {
    throw new VoiceTokenError(
      'invalid_claims',
      'voice token: claim "exp" must be a positive integer',
    );
  }
  const claims: VoiceTokenClaims = {
    accountId: str('accountId'),
    surfaceId: str('surfaceId'),
    sessionId: str('sessionId'),
    chatId: str('chatId'),
    exp,
    jti: str('jti'),
  };
  if (raw['shared'] !== undefined) {
    if (raw['shared'] !== true) {
      throw new VoiceTokenError('invalid_claims', 'voice token: claim "shared" must be true');
    }
    claims.shared = true;
  }
  if (raw['agent'] !== undefined) {
    const agent = VoiceAgentSetting.safeParse(raw['agent']);
    if (!agent.success) {
      throw new VoiceTokenError(
        'invalid_claims',
        'voice token: claim "agent" is not a valid voice agent setting',
      );
    }
    claims.agent = agent.data;
  }
  return claims;
}
