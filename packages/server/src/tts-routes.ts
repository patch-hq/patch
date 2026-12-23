// Read aloud (spec/07 § Read aloud):
//
//   POST /api/chats/:chatId/tts   { text }   ->   audio/wav
//
// One host speaks the text in the account's voice: the chat's own when it can,
// else any online one that can, so one download of Kokoro reads for every chat.
//
// NO FALLBACK: no host that can speak is a 503, a timeout a 504, an engine that
// is not ready a 503, any other failure a 502. Never an empty clip, and never
// another voice.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { TTS_CLIP_MAX_CHARS, type AuthOkHost, type WireEvent } from '@patch/wire';
import { hostCanSpeak } from '@patch/wire/audio';
import type { Roster } from './roster.js';
import type { HostLink } from './host-link.js';
import type { Registry } from './registry.js';
import { authed } from './http/authed.js';
import { serveContent } from './http/content.js';

export interface TtsRoutesDeps {
  logger: Logger;
  roster: Roster;
  hostLink: HostLink;
  /** Every registered host and what it last reported. */
  hosts: () => AuthOkHost[];
  registry: Registry;
  idGenerator: () => string;
}

const BRIDGE_SURFACE_ID = 'tts-bridge';
/** A long reply on a CPU voice engine takes a while; still bounded. */
export const TTS_TIMEOUT_MS = 90_000;

type Response = Extract<WireEvent, { type: 'patch.tts.response' }>;

/** The host that speaks for a chat, or undefined when none online can. A host that has not reported is asked: it knows. */
function speakerFor(chatHostId: string, hosts: AuthOkHost[]): string | undefined {
  const able = hosts.filter((h) => h.online && (h.host === null || hostCanSpeak(h.host)));
  return (able.find((h) => h.hostId === chatHostId) ?? able.find((h) => h.host !== null))?.hostId;
}

export function registerTtsRoutes(app: FastifyInstance, deps: TtsRoutesDeps): void {
  const pending = new Map<
    string,
    { resolve: (ev: Response) => void; timeout: NodeJS.Timeout; hostId: string }
  >();

  deps.hostLink.onEvent((event: WireEvent, from) => {
    if (event.type !== 'patch.tts.response') return;
    const w = pending.get(event.requestId);
    if (!w) return;
    if (event.hostId !== w.hostId || (from !== null && from !== w.hostId)) {
      deps.logger.warn(
        { requestId: event.requestId, asked: w.hostId, answered: event.hostId, from },
        'tts: response from a host that was not asked; ignoring',
      );
      return;
    }
    pending.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });

  app.post(
    '/api/chats/:chatId/tts',
    authed<{ Params: { chatId: string }; Body: { text?: unknown } }>(
      deps.registry,
      async (req, reply) => {
        const { chatId } = req.params;
        const text = req.body?.text;
        if (typeof text !== 'string' || text.trim() === '' || text.length > TTS_CLIP_MAX_CHARS) {
          return reply.code(400).send({
            error: 'bad_text',
            message: `text must be 1-${TTS_CLIP_MAX_CHARS} characters`,
          });
        }
        const chat = await deps.roster.get(chatId);
        if (!chat) {
          return reply
            .code(404)
            .send({ error: 'chat_not_found', message: `chat not found: ${chatId}` });
        }
        const hostId = speakerFor(chat.hostId, deps.hosts());
        if (hostId === undefined) {
          return reply.code(503).send({
            error: 'voice_unavailable',
            message:
              'No computer that is online has your voice. Choose a voice in Settings → Read aloud.',
          });
        }
        const requestId = deps.idGenerator();
        const result = await new Promise<Response | 'timeout'>((resolve) => {
          const timeout = setTimeout(() => {
            pending.delete(requestId);
            resolve('timeout');
          }, TTS_TIMEOUT_MS);
          pending.set(requestId, { resolve, timeout, hostId });
          deps.hostLink.sendTo(hostId, BRIDGE_SURFACE_ID, {
            type: 'patch.tts.request',
            requestId,
            hostId,
            text,
          });
        });
        if (result === 'timeout') {
          deps.logger.warn({ chatId, hostId }, 'tts: host did not answer in time');
          return reply
            .code(504)
            .send({
              error: 'host_timeout',
              message: 'The computer reading aloud did not answer in time',
            });
        }
        if (!result.ok || result.data === undefined) {
          const code = result.error?.code ?? 'internal';
          return reply
            .code(code === 'unavailable' ? 503 : 502)
            .send({ error: code, message: result.error?.message ?? 'read aloud failed' });
        }
        return serveContent(reply, {
          body: Buffer.from(result.data, 'base64'),
          type: result.mime ?? 'audio/wav',
          cacheControl: 'no-store',
        });
      },
    ),
  );
}
