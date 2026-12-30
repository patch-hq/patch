// Software stand-ins for the devices of spec/10 § Device check: what a Mac, a phone, a Linux app and a browser
// send the server. They sign the message the server gave them, as the real ones do.

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

export interface SoftDevice {
  kind: 'p256' | 'ed25519';
  publicKey: string;
  sign(message: string): string;
}

export function p256Device(): SoftDevice {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
  return {
    kind: 'p256',
    publicKey: b64(point),
    sign: (message) =>
      b64(sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'der' })),
  };
}

export function ed25519Device(): SoftDevice {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    kind: 'ed25519',
    publicKey: publicKey.export({ format: 'jwk' }).x!,
    sign: (message) => b64(sign(null, Buffer.from(message), privateKey)),
  };
}

const head = (major: number, n: number): Buffer =>
  n < 24
    ? Buffer.from([(major << 5) | n])
    : n < 256
      ? Buffer.from([(major << 5) | 24, n])
      : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);

const cbor = (value: unknown): Buffer => {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const text = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, text.length), text]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (value instanceof Map) {
    return Buffer.concat([
      head(5, value.size),
      ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]),
    ]);
  }
  throw new Error('not CBOR-encodable');
};

const sha256 = (data: Buffer | string): Buffer => createHash('sha256').update(data).digest();

export interface Passkey {
  credentialId: string;
  /** What `navigator.credentials.create()` returns for this challenge. */
  create(challenge: string, opts?: { origin?: string; flags?: number }): Record<string, unknown>;
  /** What `navigator.credentials.get()` returns. */
  get(
    challenge: string,
    opts?: { origin?: string; counter?: number; flags?: number },
  ): Record<string, unknown>;
}

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

/** A passkey for `rpId`, signing with a P-256 key of its own, with no attestation. */
export function passkey(rpId = 'patch.example', origin = `https://${rpId}`): Passkey {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const credentialId = randomBytes(16);
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = cbor(
    new Map<number, number | Buffer>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ]),
  );
  const counter = (n: number): Buffer => {
    const out = Buffer.alloc(4);
    out.writeUInt32BE(n);
    return out;
  };
  const clientData = (type: string, challenge: string, at: string): Buffer =>
    Buffer.from(JSON.stringify({ type, challenge, origin: at, crossOrigin: false }));
  const signer: KeyObject = privateKey;
  return {
    credentialId: b64(credentialId),
    create(challenge, opts = {}) {
      const authData = Buffer.concat([
        sha256(rpId),
        Buffer.from([opts.flags ?? UP | UV | AT]),
        counter(0),
        Buffer.alloc(16),
        Buffer.from([0, credentialId.length]),
        credentialId,
        cose,
      ]);
      const attestation = cbor(
        new Map<string, unknown>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      );
      return {
        id: b64(credentialId),
        rawId: b64(credentialId),
        type: 'public-key',
        response: {
          clientDataJSON: b64(clientData('webauthn.create', challenge, opts.origin ?? origin)),
          attestationObject: b64(attestation),
          transports: [],
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
    get(challenge, opts = {}) {
      const authData = Buffer.concat([
        sha256(rpId),
        Buffer.from([opts.flags ?? UP | UV]),
        counter(opts.counter ?? 0),
      ]);
      const data = clientData('webauthn.get', challenge, opts.origin ?? origin);
      return {
        id: b64(credentialId),
        rawId: b64(credentialId),
        type: 'public-key',
        response: {
          clientDataJSON: b64(data),
          authenticatorData: b64(authData),
          signature: b64(
            sign('sha256', Buffer.concat([authData, sha256(data)]), {
              key: signer,
              dsaEncoding: 'der',
            }),
          ),
        },
        clientExtensionResults: {},
      };
    },
  };
}
