// What passes between an app and the server for the device check (spec/10 § Device check). The server
// makes the message; the app signs its bytes unchanged and sends the proof back.

import { z } from 'zod';
import { Level } from './access/group.js';

/** The wire protocol an app must speak to check itself. Below it the server asks nothing, and above it refuses an answer with no proof. */
export const CHECK_PROTOCOL = 34;

/** The header a checked REST call carries its proof in: the proof as JSON, base64url. */
/** How long a challenge lives on the server. An app measures this from when the challenge arrived, never against `expiresAt`, which is the server's clock. */
export const CHALLENGE_LIFE_MS = 60_000;

export const CHECK_HEADER = 'x-patch-check';

export const CHECK_KINDS = ['p256', 'ed25519', 'webauthn'] as const;
export const CheckKind = z.enum(CHECK_KINDS);
export type CheckKind = z.infer<typeof CheckKind>;

export const CHECK_ERRORS = [
  'check_required',
  'check_failed',
  'check_unknown_device',
  'check_unreadable',
] as const;
export type CheckError = (typeof CHECK_ERRORS)[number];

/** What a WebAuthn ceremony returned, as the browser's `toJSON()` gives it. The library reads it. */
const WebAuthnJson = z.record(z.string(), z.unknown());

const proofId = z.string().min(1).max(64);

/** The answer to a challenge. A device not yet set up adds its key, or sends a registration. */
export const CheckProof = z.union([
  z
    .object({
      id: proofId,
      kind: z.enum(['p256', 'ed25519']),
      signature: z.string().min(1).max(512),
      publicKey: z.string().min(1).max(512).optional(),
    })
    .strict(),
  z.object({ id: proofId, kind: z.literal('webauthn'), assertion: WebAuthnJson }).strict(),
  z.object({ id: proofId, kind: z.literal('webauthn'), registration: WebAuthnJson }).strict(),
]);
export type CheckProof = z.infer<typeof CheckProof>;

export const CheckedDecision = z.enum(['approve', 'approve_with_session_allow']);
export type CheckedDecision = z.infer<typeof CheckedDecision>;

/** `POST /api/check/challenge`. */
export const CheckChallengeBody = z.discriminatedUnion('for', [
  z
    .object({
      for: z.literal('answer'),
      requestId: z.string().min(1),
      decision: CheckedDecision,
      /** The wider level chosen, which the proof is bound to: one made for once does not allow all agents. */
      level: Level.optional(),
    })
    .strict(),
  z.object({ for: z.literal('join') }).strict(),
]);
export type CheckChallengeBody = z.infer<typeof CheckChallengeBody>;

export const CheckChallenge = z
  .object({
    id: proofId,
    /** UTF-8 text to sign, unchanged. */
    message: z.string().min(1),
    expiresAt: z.number().int().positive(),
    /** For a passkey: `challenge` is `base64url(sha256(message))`. */
    webauthn: z
      .object({ challenge: z.string(), userId: z.string(), userName: z.string() })
      .strict(),
  })
  .strict();
export type CheckChallenge = z.infer<typeof CheckChallenge>;

/** `{required: false}`: the answer needs nothing, send it as it is. */
export const CheckChallengeAnswer = z.union([
  z.object({ required: z.literal(false) }).strict(),
  CheckChallenge.extend({ required: z.literal(true) }).strict(),
]);
export type CheckChallengeAnswer = z.infer<typeof CheckChallengeAnswer>;

/** A checked REST call made without a proof, refused 403, or with one that did not hold. */
export const CheckRefusal = z
  .object({
    error: z.enum(CHECK_ERRORS),
    message: z.string().min(1),
    challenge: CheckChallenge.optional(),
  })
  .strict();
export type CheckRefusal = z.infer<typeof CheckRefusal>;

/** `POST /api/check/requests`: a device that is not set up asks to be allowed to approve. */
export const CheckRequestBody = z.object({ proof: CheckProof }).strict();
export type CheckRequestBody = z.infer<typeof CheckRequestBody>;

export const CheckDevice = z
  .object({
    surfaceId: z.string().min(1),
    kind: CheckKind,
    label: z.string(),
    addedAt: z.number().int().nonnegative(),
  })
  .strict();
export type CheckDevice = z.infer<typeof CheckDevice>;

export const CheckPendingRequest = z
  .object({ id: z.string().min(1), label: z.string(), kind: CheckKind, expiresAt: z.number() })
  .strict();
export type CheckPendingRequest = z.infer<typeof CheckPendingRequest>;

/** `GET /api/check/state`. */
export const CheckState = z
  .object({
    protocol: z.literal(CHECK_PROTOCOL),
    required: z.boolean(),
    setUp: z.boolean(),
    broken: z.boolean(),
    /** This device has a check key. */
    enrolled: z.boolean(),
    devices: z.array(CheckDevice),
    requests: z.array(CheckPendingRequest),
  })
  .strict();
export type CheckState = z.infer<typeof CheckState>;

export const CHECK_OUTCOMES = ['allowed', 'denied', 'expired'] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];
