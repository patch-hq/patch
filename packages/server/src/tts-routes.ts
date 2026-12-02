// Read aloud with an AI voice (spec/07):
//
//   POST /api/chats/:chatId/tts   { text }   ->   audio/wav
//
// The host that owns the chat speaks the text with its own voice engine
// (Kokoro or ElevenLabs, as Settings chose) and the clip comes back here to be
// played by the phone, so reading aloud never uses the phone's basic voice.
//
// NO FALLBACK: an offline host is a 503, a timeout a 504, an engine that is not
// ready a 503, any other failure a 502. Never an empty clip.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { TTS_CLIP_MAX_CHARS, type WireEvent } from '@patch/wire';
import type { ChatRegistry } from './chat-registry.js';
import type { HostLink } from './host-link.js';
import { requireAuth } from './folder-routes.js';
import type { Registry } from './registry.js';

export interface TtsRoutesDeps {
  logger: Logger;
  chatRegistry: ChatRegistry;
  hostLink: HostLink;
  registry: Registry;
  idGenerator: () => string;
}

const BRIDGE_SURFACE_ID = 'tts-bridge';
/** A long reply on a CPU voice engine takes a while; still bounded. */
export const TTS_TIMEOUT_MS = 90_000;

type Response = Extract<WireEvent, { type: 'patch.tts.response' }>;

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

  app.post<{ Params: { chatId: string }; Body: { text?: unknown } }>(
    '/api/chats/:chatId/tts',
    async (req, reply) => {
      try {
        await requireAuth(req, deps.registry);
      } catch (e) {
        return reply
          .code((e as Error & { statusCode?: number }).statusCode ?? 401)
          .send({ error: (e as Error).message });
      }
      const { chatId } = req.params;
      const text = req.body?.text;
      if (typeof text !== 'string' || text.trim() === '' || text.length > TTS_CLIP_MAX_CHARS) {
        return reply.code(400).send({
          error: 'bad_text',
          message: `text must be 1-${TTS_CLIP_MAX_CHARS} characters`,
        });
      }
      const chat = deps.chatRegistry.get(chatId);
      if (!chat) {
        return reply
          .code(404)
          .send({ error: 'chat_not_found', message: `chat not found: ${chatId}` });
      }
      const hostId = chat.hostId;
      if (!deps.hostLink.isOnline(hostId)) {
        return reply
          .code(503)
          .send({ error: 'host_offline', message: `${hostId} is offline`, hostId });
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
          .send({ error: 'host_timeout', message: `${hostId} did not answer in time` });
      }
      if (!result.ok || result.data === undefined) {
        const code = result.error?.code ?? 'internal';
        return reply
          .code(code === 'unavailable' ? 503 : 502)
          .send({ error: code, message: result.error?.message ?? 'read aloud failed' });
      }
      const bytes = Buffer.from(result.data, 'base64');
      return reply
        .code(200)
        .header('content-type', result.mime ?? 'audio/wav')
        .header('content-length', String(bytes.byteLength))
        .send(bytes);
    },
  );
}
