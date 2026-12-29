import { type RecentVoice } from '@patch/wire';
import type { AudioSessionRole } from '@patch/wire/audio';
import { engineErrorOf, ndjsonLines } from '@patch/wire/direct-call-runtime';
import { restPlatform, type UploadFile } from '../../platform.js';
import { ApiError, request, requestResponse } from '../request.js';

export const voiceApi = {
  /** spec/16 § Who is speaking — a recorded sample's voiceprint, from the Manager's home host. */
  voiceprint: (pcm: string) =>
    request<{ voiceprint: number[]; seconds: number }>('/api/voice/voiceprint', {
      method: 'POST',
      repeatable: true,
      body: { pcm },
    }),
  /** The voices the voice devices heard lately, for enrolment. */
  recentVoices: () => request<{ recent: RecentVoice[] }>('/api/voice/recent-voices'),
  /** A one-shot voice-session token bound to this surface and `chatId` (spec/07). */
  voiceToken: (chatId: string, role: AudioSessionRole) =>
    request<{
      token: string;
      sessionId: string;
      audioUrl: string;
      expiresAt: number;
      /** The host settles a dictation's words, so the surface may ask for `resumable`. Absent: it may not. */
      resumable?: boolean;
    }>('/api/voice/token', {
      method: 'POST',
      repeatable: true,
      body: { chatId, role, surfaceKind: restPlatform().surfaceKind },
    }),
  /**
   * A recorded voice note: the host transcribes the clip and the server sends `prefix` (text
   * already typed into the composer) plus the transcript as the chat's next user turn. `text` is
   * that turn as sent. Waits for the link rather than failing on the clock. `localId` is the id the
   * surface minted for the note: sent again with the same one, it is the same turn to the host.
   */
  voiceNote: (
    chatId: string,
    audio: UploadFile,
    prefix = '',
    localId?: string,
  ): Promise<{ ok: true; transcript: string; text: string }> =>
    request('/api/voice/note', {
      method: 'POST',
      // With its localId it is the same turn however often it arrives.
      repeatable: localId !== undefined,
      form: {
        fields: {
          chatId,
          surfaceKind: restPlatform().surfaceKind,
          prefix,
          ...(localId === undefined ? {} : { localId }),
        },
        parts: [{ field: 'audio', ...audio }],
      },
    }),
  /** Transcribe a clip without sending it as a turn: the text lands in the composer for the user to edit. Waits for the link. */
  voiceTranscribe: (
    audio: UploadFile,
    opts: { engine?: 'whisper' } = {},
  ): Promise<{ ok: true; transcript: string }> =>
    request('/api/voice/transcribe', {
      method: 'POST',
      repeatable: true,
      form: {
        fields: { surfaceKind: restPlatform().surfaceKind, ...opts },
        parts: [{ field: 'audio', ...audio }],
      },
    }),
  /** Dictation mode asks whether the speaker has finished (spec/07 § Dictation mode). */
  voiceTurnCheck: (audio: UploadFile): Promise<{ ok: true; probability: number }> =>
    request('/api/voice/turn-check', {
      method: 'POST',
      repeatable: true,
      form: { parts: [{ field: 'audio', ...audio }] },
    }),
  /** A direct call's cloud speech and turns (spec/07 § Direct calls); a refusal rejects as the engine's own error. */
  voiceDirect: async <T>(path: string, body: object): Promise<T> => {
    try {
      return await request<T>(path, { method: 'POST', body });
    } catch (e) {
      throw (e instanceof ApiError && engineErrorOf(e.body)) || e;
    }
  },
  /** A direct call has ended, with what its engines were sent. The host counts one report once, so it may be sent again. */
  directCallEnded: (body: object, signal?: AbortSignal) =>
    request<{ ok: true }>('/api/voice/direct/end', {
      method: 'POST',
      repeatable: true,
      body,
      ...(signal ? { signal } : {}),
    }),
  /** The reply's audio as newline-delimited JSON lines, as they arrive. `signal` hangs up. */
  voiceDirectStream: async function* (
    path: string,
    body: object,
    signal: AbortSignal,
  ): AsyncGenerator<unknown> {
    const res = await requestResponse(path, { method: 'POST', body, signal, stream: true });
    if (!res.body) throw new Error('this device cannot read a streamed answer');
    yield* ndjsonLines(res.body);
  },
  /** Read aloud: the chat's host speaks `text` and the WAV clip comes back. */
  ttsClip: async (chatId: string, text: string): Promise<ArrayBuffer> =>
    (
      await requestResponse(`/api/chats/${encodeURIComponent(chatId)}/tts`, {
        method: 'POST',
        body: { text },
      })
    ).arrayBuffer(),
};
