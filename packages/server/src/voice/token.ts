// `POST /api/voice/token`: decides whether a surface may open a voice session
// on a chat, and if so hands it the signed token the chat's host will verify.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import {
  isDeviceSurfaceKind,
  verifySurfaceCredential,
  type MintVoiceTokenOptions,
  type VoiceTokenClaims,
} from '@patch/auth';
import type { Registry } from '../registry.js';
import type { Roster } from '../roster.js';
import { z } from 'zod';
import { AudioSessionRole, draftDictationHostId, VoiceAgentSetting } from '@patch/wire/audio';

/** Mints a voice token with the account key; built once from the registry. */
export type MintVoice = (
  args: Omit<MintVoiceTokenOptions, 'privateKey'>,
) => Promise<{ token: string; claims: VoiceTokenClaims }>;

/**
 * A credential whose label starts with this may ask for a voice agent setup of
 * its own for one session (`agent` on the mint request). Test tooling such as
 * the voice benchmark uses it so it never has to change the account's setting.
 */
export const TEST_CREDENTIAL_LABEL_PREFIX = 'test-';

export interface VoiceTokenRouteOpts {
  logger: Logger;
  registry: Registry;
  /**
   * The server's chat index, used to validate that the requested `chatId`
   * actually exists under this account BEFORE a token is minted (E1-d1).
   * Minting a usable token for a garbage/foreign chatId is a security hole:
   * the surface could open an audio session bound to a chat it does not own.
   */
  roster: Roster;
  mintVoice: MintVoice;
  /** Whether a host is connected — scopes a `draft:<hostId>` dictation preview (no chat yet). */
  isHostOnline: (hostId: string) => boolean;
  /** The wire protocol the host speaks: what of a voice token it can read. */
  hostProtocol: (hostId: string) => number;
  /**
   * Records which host this session belongs to, so the `/audio/:sessionId`
   * relay (`audio-relay.ts`) knows where to send it — the chat's OWN host,
   * which a surface reaching only the server otherwise has no way to name
   * (spec/07 § Voice is a per-host capability).
   */
  recordSessionHost: (sessionId: string, hostId: string) => void;
  /** A session was minted for this surface on this chat, so it holds a call there until the host says so. */
  noteSession?: (surfaceId: string, chatId: string) => void;
  /** Test hook: deterministic clock. */
  nowMs?: () => number;
  /** Test hook: deterministic sessionId factory (group 14, DX m2). */
  sessionIdFactory?: () => string;
  /** Test hook: deterministic JTI factory (group 14, DX m2). */
  jtiFactory?: () => string;
  /** Test hook: stub credential verifier (defaults to @patch/auth). */
  verifyCredential?: typeof verifySurfaceCredential;
}

/** The first host protocol that reads a voice token's `shared` claim. */
const SPEAKER_VERDICT_PROTOCOL = 21;

const MintRequestBody = z
  .object({
    chatId: z.string().min(1),
    role: AudioSessionRole,
    surfaceKind: z.enum(['web', 'desktop', 'mobile', 'device']),
    agent: VoiceAgentSetting.optional(),
  })
  .strict();

export function registerVoiceTokenRoute(app: FastifyInstance, opts: VoiceTokenRouteOpts): void {
  app.post('/api/voice/token', async (req, reply) => {
    // Auth: presence-tracked WS sessions surface their (accountId, surfaceId)
    // via the Authorization Bearer header (the EdDSA-JWT). For group 13 we
    // accept the same header the WS hub does: the registry exposes
    // verifySurfaceJwt — but to stay decoupled here, we lean on the
    // presence layer's "is this surface authed?" lookup, which the WS hub
    // populates after `auth.ok`. NO FALLBACK: missing/invalid → 401.
    const authHeader = req.headers['authorization'];
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'missing bearer' });
    }
    const jwt = authHeader.slice('Bearer '.length).trim();
    const account = opts.registry.getAccount();
    if (!account) {
      return reply.code(401).send({ error: 'no account' });
    }
    if (opts.registry.isRevoked === undefined) {
      // Defensive: shouldn't happen with the real Registry, but keeps the
      // type narrowing honest under tests that inject a partial stub.
      return reply.code(500).send({ error: 'registry missing isRevoked' });
    }
    const verify = opts.verifyCredential ?? verifySurfaceCredential;
    const nowSec = Math.floor((opts.nowMs ? opts.nowMs() : Date.now()) / 1000);
    let claims;
    try {
      // A voice device's credential carries no `exp` by design (spec/16), and
      // its host fetches this token on its behalf with that credential. Every
      // other surface kind still needs an `exp`.
      claims = await verify(jwt, {
        userPublicKey: account.userPublicKey,
        now: nowSec,
        expectAnyExp: true,
      });
      if (!isDeviceSurfaceKind(claims.surface_kind) && claims.exp === undefined) {
        throw new Error('credential has no exp');
      }
    } catch (err) {
      opts.logger.warn({ err: (err as Error).message }, 'voice-token: jwt verify failed');
      return reply.code(401).send({ error: 'invalid bearer' });
    }
    if (opts.registry.isRevoked(claims.surface_id)) {
      return reply.code(401).send({ error: 'surface revoked' });
    }
    const identity = { accountId: account.accountId, surfaceId: claims.surface_id };
    const parsed = MintRequestBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
    }
    // E1-d1: validate the chat exists (and therefore belongs to this single-
    // account server) BEFORE minting. The roster mirrors the host's
    // chats; an unknown chatId means there is nothing to bind a voice session
    // to. NO FALLBACK — reject with a specific code rather than handing out a
    // usable token for a garbage id.
    // A new-chat dictation preview has no chat yet: `draft:<hostId>`, voice-note
    // only, and the host must be connected (still no token for a garbage id).
    const draftHostId = draftDictationHostId(parsed.data.chatId);
    // A draft whose host is away is not a garbage id: say so by name, as the
    // rest of the server does, rather than reporting a chat that never existed.
    if (
      draftHostId !== null &&
      parsed.data.role === 'voice-note' &&
      !opts.isHostOnline(draftHostId)
    ) {
      opts.logger.warn({ hostId: draftHostId }, 'voice-token: rejected mint, host offline');
      return reply.code(503).send({
        error: 'host_offline',
        message: `${opts.registry.hostLabel(draftHostId)} is offline`,
        hostId: draftHostId,
      });
    }
    const chat =
      draftHostId !== null
        ? parsed.data.role === 'voice-note' && opts.isHostOnline(draftHostId)
          ? { hostId: draftHostId }
          : undefined
        : await opts.roster.get(parsed.data.chatId);
    if (!chat) {
      opts.logger.warn(
        { chatId: parsed.data.chatId, surfaceId: identity.surfaceId },
        'voice-token: rejected mint for unknown chatId',
      );
      return reply.code(404).send({ error: 'chat_not_found' });
    }
    if (parsed.data.agent && !claims.label.startsWith(TEST_CREDENTIAL_LABEL_PREFIX)) {
      opts.logger.warn(
        { surfaceId: identity.surfaceId },
        'voice-token: agent override refused for a credential not labelled for testing',
      );
      return reply.code(403).send({ error: 'agent_override_needs_test_credential' });
    }
    const sessionId = opts.sessionIdFactory
      ? opts.sessionIdFactory()
      : randomBytes(12).toString('hex');
    const now = opts.nowMs ? opts.nowMs() : Date.now();
    const minted = await opts.mintVoice({
      accountId: identity.accountId,
      surfaceId: identity.surfaceId,
      sessionId,
      chatId: parsed.data.chatId,
      ...(parsed.data.agent ? { agent: parsed.data.agent } : {}),
      // A screen or a voice device is spoken into by whoever is near it, so the host is told to judge
      // who speaks. A host before protocol 21 refuses a claim it does not know, and judges nobody.
      ...(isDeviceSurfaceKind(claims.surface_kind) &&
      opts.hostProtocol(chat.hostId) >= SPEAKER_VERDICT_PROTOCOL
        ? { shared: true as const }
        : {}),
      nowMs: now,
      ...(opts.jtiFactory ? { jti: opts.jtiFactory() } : {}),
    });
    // The chat's own host, so `/audio/:sessionId` (audio-relay.ts) knows where
    // to send this session — a surface reaching only the server has no other
    // way to name it (spec/07 § Voice is a per-host capability).
    opts.recordSessionHost(sessionId, chat.hostId);
    opts.noteSession?.(identity.surfaceId, parsed.data.chatId);
    opts.logger.info(
      {
        accountId: identity.accountId,
        surfaceId: identity.surfaceId,
        sessionId,
        hostId: chat.hostId,
      },
      'voice-token minted',
    );
    return reply.code(200).send({
      token: minted.token,
      sessionId,
      expiresAt: minted.claims.exp,
      audioUrl: `/audio/${sessionId}`,
    });
  });
}
