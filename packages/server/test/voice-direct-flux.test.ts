// Deepgram Flux on the server (spec/07 § Direct calls): the device opens one stream
// and feeds it the microphone; both go to the chat's host, and the host's events
// come back as newline-delimited JSON.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

class FluxHost extends InProcessHostLink {
  /** What the host does when the stream opens: say ready, fail, or go silent. */
  onOpen: 'ready' | 'refuse' | 'silent' = 'ready';

  /** What the server forwarded to the host, as events. */
  get events(): WireEvent[] {
    return this.sent.map((s) => s.event);
  }

  override send(surfaceId: string, event: WireEvent): boolean {
    const sent = super.send(surfaceId, event);
    this.react(event, 'd1');
    return sent;
  }
  override sendTo(hostId: string, surfaceId: string, event: WireEvent): boolean {
    const sent = super.sendTo(hostId, surfaceId, event);
    if (sent) this.react(event, hostId);
    return sent;
  }
  private react(event: WireEvent, from: string): void {
    if (event.type === 'patch.voice.direct_flux_open') {
      if (this.onOpen === 'ready') {
        void this.emit(
          {
            type: 'patch.voice.direct_flux_event',
            requestId: event.requestId,
            event: { kind: 'ready' },
          },
          from,
        );
      } else if (this.onOpen === 'refuse') {
        void this.emit(
          {
            type: 'patch.voice.direct_flux_closed',
            requestId: event.requestId,
            ok: false,
            retryable: false,
            error: { code: 'engine_failed', message: 'the key was refused' },
          },
          from,
        );
      }
    }
    if (event.type === 'patch.voice.direct_flux_audio') {
      void this.emit(
        {
          type: 'patch.voice.direct_flux_event',
          requestId: event.requestId,
          event: { kind: 'end', turnIndex: 0, transcript: 'hello', windowEnd: 1, costUsd: 0.0001 },
        },
        from,
      );
      void this.emit(
        {
          type: 'patch.voice.direct_flux_closed',
          requestId: event.requestId,
          ok: true,
          audioSeconds: 1,
          costUsd: 0.0001,
        },
        from,
      );
    }
  }
}

describe('Flux routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-flux-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function makeApp(kind: 'desktop' | 'terminal' = 'desktop') {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(43));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: kind, label: 'mac', issuedAt: 1 });
    const hostLink = new FluxHost();
    const built = await buildAll({ logger: false, registry, hostLink, directSpeechTimeoutMs: 200 });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/c1' });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: kind,
      label: 'mac',
    });
    return { built, hostLink, auth: { authorization: `Bearer ${jwt}` } };
  }
  const open = { chatId: 'c1', model: 'flux-general-en', eotThreshold: 0.7, eotTimeoutMs: 5000 };

  it('opens the stream on the host with the settings, takes the microphone, and returns Flux’s events', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      const opened = built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/flux',
        headers: auth,
        payload: { ...open, eagerEotThreshold: 0.5 },
      });
      await vi.waitFor(() =>
        expect(hostLink.events.some((e) => e.type === 'patch.voice.direct_flux_open')).toBe(true),
      );
      const req = hostLink.events.find((e) => e.type === 'patch.voice.direct_flux_open') as Extract<
        WireEvent,
        { type: 'patch.voice.direct_flux_open' }
      >;
      expect(req).toMatchObject({
        chatId: 'c1',
        model: 'flux-general-en',
        eotThreshold: 0.7,
        eagerEotThreshold: 0.5,
        eotTimeoutMs: 5000,
      });
      const audio = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/flux/audio',
        headers: auth,
        payload: { chatId: 'c1', sessionId: req.requestId, seq: 0, pcmBase64: 'AAEC' },
      });
      expect(audio.statusCode).toBe(204);
      expect(hostLink.events.find((e) => e.type === 'patch.voice.direct_flux_audio')).toMatchObject(
        {
          requestId: req.requestId,
          seq: 0,
        },
      );
      const res = await opened;
      expect(res.headers['content-type']).toContain('application/x-ndjson');
      const lines = res.body
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines[0]).toEqual({ sessionId: req.requestId });
      expect(lines[1]).toEqual({ event: { kind: 'ready' } });
      expect(lines[2].event).toMatchObject({ kind: 'end', transcript: 'hello' });
      expect(lines.at(-1)).toMatchObject({ done: true, costUsd: 0.0001 });
    } finally {
      await built.app.close();
    }
  });

  it('a host refusal comes back as an error line saying it is not worth retrying', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      hostLink.onOpen = 'refuse';
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/flux',
        headers: auth,
        payload: open,
      });
      const lines = res.body
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines.at(-1)).toEqual({ error: { message: 'the key was refused', retryable: false } });
    } finally {
      await built.app.close();
    }
  });

  it('a host that goes quiet ends the stream with a retryable error and is told to close it', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      hostLink.onOpen = 'silent';
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const opened = built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/flux',
        headers: auth,
        payload: open,
      });
      await vi.waitFor(() =>
        expect(hostLink.events.some((e) => e.type === 'patch.voice.direct_flux_open')).toBe(true),
      );
      await vi.advanceTimersByTimeAsync(20_001);
      const res = await opened;
      const lines = res.body
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines.at(-1)).toMatchObject({ error: { retryable: true } });
      expect(hostLink.events.some((e) => e.type === 'patch.voice.direct_flux_close')).toBe(true);
    } finally {
      vi.useRealTimers();
      await built.app.close();
    }
  });

  it('a host that drops mid-stream ends it at once', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      hostLink.onOpen = 'silent';
      const opened = built.app.inject({
        method: 'POST',
        url: '/api/voice/direct/flux',
        headers: auth,
        payload: open,
      });
      await vi.waitFor(() =>
        expect(hostLink.events.some((e) => e.type === 'patch.voice.direct_flux_open')).toBe(true),
      );
      hostLink.setStatus('offline');
      const res = await opened;
      const lines = res.body
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines.at(-1)).toMatchObject({ error: { retryable: true } });
    } finally {
      await built.app.close();
    }
  });

  it('closes the stream on the host when the device hangs up', async () => {
    const { built, hostLink, auth } = await makeApp();
    try {
      hostLink.onOpen = 'silent';
      await built.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (built.app.server.address() as { port: number }).port;
      const hangUp = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/voice/direct/flux`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify(open),
        signal: hangUp.signal,
      });
      await res.body!.getReader().read();
      hangUp.abort();
      await vi.waitFor(() =>
        expect(hostLink.events.some((e) => e.type === 'patch.voice.direct_flux_close')).toBe(true),
      );
    } finally {
      await built.app.close();
    }
  });

  it('refuses audio for a stream that is not this device’s, bad settings, and an unknown chat', async () => {
    const { built, auth } = await makeApp();
    try {
      const audio = (sessionId: string) =>
        built.app.inject({
          method: 'POST',
          url: '/api/voice/direct/flux/audio',
          headers: auth,
          payload: { chatId: 'c1', sessionId, seq: 0, pcmBase64: 'AAEC' },
        });
      expect((await audio('nope')).statusCode).toBe(404);
      const post = (payload: object) =>
        built.app.inject({ method: 'POST', url: '/api/voice/direct/flux', headers: auth, payload });
      expect((await post({ ...open, eotThreshold: 0.2 })).statusCode).toBe(400);
      expect((await post({ ...open, eotTimeoutMs: 100 })).statusCode).toBe(400);
      expect((await post({ ...open, chatId: 'nope' })).statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });
});
