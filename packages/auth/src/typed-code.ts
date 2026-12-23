// Proving a typed pairing code without sending it (spec/10 § Short pairing
// code), with OPAQUE (RFC 9807). The server that shows a code registers it with
// itself; the device that types it runs the login. Both sides learn whether the
// code matched and derive the same session key, and nothing that would let
// anyone else find the code crosses the wire.
//
// The server's identity (its relay key, or its public address) is bound into the
// exchange, and the device uses the one it actually connected to. So a server
// that merely claims a code's slot cannot pass the device's messages on to the
// server showing the code.
//
// Its own entry point (`@patch/auth/typed-code`): only the server and the desktop
// app load it, and it needs Node.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { client, ready, server } from '@serenity-kit/opaque';

// The registration never leaves the server's memory and a guess can only be made
// against a live server, so there is no offline attack for stretching to slow
// down; a heavier setting would only stall the server's event loop.
const STRETCHING = {
  'argon2id-custom': { iterations: 1, memory: 1024, parallelism: 1 },
} as const;

/** Which server an exchange is with: the relay key a device connects to, or the public address. */
export type TypedCodeServer = { serverKey: string } | { server: string };

export interface TypedCodeParties {
  slot: string;
  server: TypedCodeServer;
}

const identifiers = ({
  slot,
  server: at,
}: TypedCodeParties): { client: string; server: string } => ({
  client: slot,
  server: 'serverKey' in at ? `relay:${at.serverKey}` : at.server,
});

/** Resolves once the library's WebAssembly has compiled; rejects when it cannot. */
export function loadTypedCode(): Promise<void> {
  return ready;
}

/** What the server keeps for one code, in memory only. */
export interface TypedCodeRecord {
  setup: string;
  record: string;
}

export async function registerTypedCode(
  code: string,
  parties: TypedCodeParties,
): Promise<TypedCodeRecord> {
  await ready;
  const setup = server.createSetup();
  const begun = client.startRegistration({ password: code });
  const { registrationResponse } = server.createRegistrationResponse({
    serverSetup: setup,
    userIdentifier: parties.slot,
    registrationRequest: begun.registrationRequest,
  });
  const { registrationRecord } = client.finishRegistration({
    password: code,
    clientRegistrationState: begun.clientRegistrationState,
    registrationResponse,
    identifiers: identifiers(parties),
    keyStretching: STRETCHING,
  });
  return { setup, record: registrationRecord };
}

/** The server's answer to a device's first message. Throws on a message that is not one. */
export async function answerTypedCode(
  held: TypedCodeRecord,
  parties: TypedCodeParties,
  request: string,
): Promise<{ state: string; response: string }> {
  await ready;
  const { serverLoginState, loginResponse } = server.startLogin({
    serverSetup: held.setup,
    registrationRecord: held.record,
    userIdentifier: parties.slot,
    startLoginRequest: request,
    identifiers: identifiers(parties),
  });
  return { state: serverLoginState, response: loginResponse };
}

/** The session key, when the device's proof shows it typed the code; null when it does not. */
export async function checkTypedCode(
  state: string,
  parties: TypedCodeParties,
  proof: string,
): Promise<string | null> {
  await ready;
  try {
    return server.finishLogin({
      serverLoginState: state,
      finishLoginRequest: proof,
      identifiers: identifiers(parties),
    }).sessionKey;
  } catch {
    return null;
  }
}

/** A device's first message, and what it keeps to read the answer. */
export async function beginTypedCode(code: string): Promise<{ state: string; request: string }> {
  await ready;
  const { clientLoginState, startLoginRequest } = client.startLogin({ password: code });
  return { state: clientLoginState, request: startLoginRequest };
}

/**
 * The device's proof and the session key, or null when the server did not show
 * that it holds the code: a wrong code, or not the server the code is from.
 */
export async function proveTypedCode(
  state: string,
  code: string,
  parties: TypedCodeParties,
  response: string,
): Promise<{ proof: string; sessionKey: string } | null> {
  await ready;
  const done = client.finishLogin({
    clientLoginState: state,
    loginResponse: response,
    password: code,
    identifiers: identifiers(parties),
    keyStretching: STRETCHING,
  });
  return done ? { proof: done.finishLoginRequest, sessionKey: done.sessionKey } : null;
}

/** Who sealed a message, so one side's can never be read back to it as the other's. */
export type Sealer = 'device' | 'server';

const sealKey = (sessionKey: string, by: Sealer): Buffer =>
  Buffer.from(
    hkdfSync('sha256', Buffer.from(sessionKey, 'base64url'), '', `patch-typed-code|${by}`, 32),
  );

/** `value` encrypted and authenticated with the session key (AES-256-GCM). */
export function sealTypedCode(sessionKey: string, by: Sealer, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(sessionKey, by), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

/** What `sealTypedCode` sealed. Throws when it was not sealed by `by` with this key. */
export function openTypedCode(sessionKey: string, by: Sealer, sealed: string): unknown {
  const raw = Buffer.from(sealed, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', sealKey(sessionKey, by), raw.subarray(0, 12), {
    authTagLength: 16,
  });
  decipher.setAuthTag(raw.subarray(-16));
  return JSON.parse(
    Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString('utf8'),
  );
}
