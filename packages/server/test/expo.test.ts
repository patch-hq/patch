// Direct unit coverage of src/notifications/expo.ts — ExpoPushBackend posts to
// Expo's push API (https://exp.host/--/api/v2/push/send) and maps its
// response into the PushBackend contract. Mocks global `fetch` — no real
// network call is ever made.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ExpoPushBackend,
  MESSAGES_CHANNEL_ID,
  QUESTION_CHANNEL_ID,
  TIMER_CHANNEL_ID,
  URGENT_CHANNEL_ID,
} from '../src/notifications/expo.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('ExpoPushBackend.send — tokens.length === 0 short-circuit', () => {
  it('returns zero counts without calling fetch', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    const result = await backend.send([], { title: 't', body: 'b' });
    expect(result).toEqual({ delivered: 0, failed: [], permanentlyRejected: [], reasons: {} });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('ExpoPushBackend.send — request shape', () => {
  it('posts to the Expo push endpoint with title/body/data and high priority', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    const result = await backend.send(['ExponentPushToken[tok-a]'], {
      title: 'Patch',
      body: 'hello',
      data: { chatId: 'c1' },
    });
    expect(result).toMatchObject({
      delivered: 1,
      failed: [],
      permanentlyRejected: [],
      reasons: {},
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://exp.host/--/api/v2/push/send');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual([
      {
        to: 'ExponentPushToken[tok-a]',
        title: 'Patch',
        body: 'hello',
        data: { chatId: 'c1', channelId: 'patch_messages_v2' },
        priority: 'high',
        channelId: 'patch_messages_v2',
      },
    ]);
  });

  it("lifts data.categoryId to the message's own categoryId so Android attaches the action buttons", async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    vi.stubGlobal('fetch', fetchSpy);
    await new ExpoPushBackend().send(['ExponentPushToken[tok-a]'], {
      title: 't',
      body: 'b',
      data: { chatId: 'c1', categoryId: 'patch_dynamic' },
    });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [message] = JSON.parse(init.body as string) as Array<{ categoryId?: string }>;
    expect(message.categoryId).toBe('patch_dynamic');
  });

  it('sets priority=high for an urgent push', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    await backend.send(['ExponentPushToken[tok-a]'], { title: 't', body: 'b', urgent: true });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [message] = JSON.parse(init.body as string) as Array<{ priority: string }>;
    expect(message.priority).toBe('high');
  });

  it.each([
    ['normal', {}],
    ['silent', { silent: true }],
    ['urgent', { urgent: true, sound: 'urgent' as const }],
  ])('sends a %s push at high priority so Doze cannot defer it', async (_rung, flags) => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    await backend.send(['ExponentPushToken[tok-a]'], { title: 't', body: 'b', ...flags });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [message] = JSON.parse(init.body as string) as Array<{ priority: string }>;
    expect(message.priority).toBe('high');
  });

  it('puts a silent push on the quiet channel with no sound', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    await backend.send(['ExponentPushToken[tok-a]'], { title: 't', body: 'b', silent: true });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [message] = JSON.parse(init.body as string) as Array<{
      channelId?: string;
      sound?: unknown;
    }>;
    expect(message.channelId).toBe('patch_quiet');
    expect(message.sound).toBeNull();
  });

  it.each([
    ['urgent', URGENT_CHANNEL_ID, 'patch_urgent_v2'],
    ['question', QUESTION_CHANNEL_ID, 'patch_question_v2'],
    ['timer', TIMER_CHANNEL_ID, 'patch_timer'],
  ] as const)(
    'puts a %s push on its own channel with the default sound',
    async (sound, channel, channelId) => {
      const fetchSpy = vi.fn(async () =>
        jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }),
      );
      vi.stubGlobal('fetch', fetchSpy);
      const backend = new ExpoPushBackend();
      await backend.send(['ExponentPushToken[tok-a]'], {
        title: 't',
        body: 'b',
        urgent: true,
        sound,
      });
      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      const [message] = JSON.parse(init.body as string) as Array<{
        channelId?: string;
        sound?: unknown;
      }>;
      expect(message.channelId).toBe(channel);
      expect(channel).toBe(channelId);
      expect(message.sound).toBe('default');
    },
  );

  // The phone makes these channels; a push on a channel it never made plays the default sound.
  it('names only channels the phone app creates', () => {
    const app = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../apps/mobile/src/lib/push.ts'),
      'utf8',
    );
    for (const id of [URGENT_CHANNEL_ID, QUESTION_CHANNEL_ID, TIMER_CHANNEL_ID, 'patch_quiet']) {
      expect(app).toContain(`setNotificationChannelAsync('${id}'`);
    }
    const responses = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '../../../apps/mobile/src/lib/notificationResponses.ts',
      ),
      'utf8',
    );
    expect(responses).toContain(`MESSAGES_CHANNEL = '${MESSAGES_CHANNEL_ID}'`);
  });

  it('omits data when not given', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    await backend.send(['ExponentPushToken[tok-a]'], { title: 't', body: 'b' });
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [message] = JSON.parse(init.body as string) as Array<Record<string, unknown>>;
    expect('data' in message).toBe(false);
  });
});

describe('ExpoPushBackend.send — response mapping', () => {
  it('maps a mix of ok / error tickets to delivered/failed', async () => {
    const fetchSpy = vi.fn(async () =>
      jsonResponse({
        data: [
          { status: 'ok', id: 'ticket-1' },
          {
            status: 'error',
            message: 'device not registered',
            details: { error: 'DeviceNotRegistered' },
          },
          { status: 'error', message: 'rate limited', details: { error: 'MessageRateExceeded' } },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    const result = await backend.send(['tok-a', 'tok-b', 'tok-c'], { title: 't', body: 'b' });
    expect(result.delivered).toBe(1);
    expect(result.failed).toEqual(['tok-b', 'tok-c']);
    expect(result.reasons).toEqual({
      'tok-b': 'DeviceNotRegistered',
      'tok-c': 'MessageRateExceeded',
    });
    // Only DeviceNotRegistered is a permanent rejection — a rate limit is
    // transient and must not prune the token (NO FALLBACK: only prune on an
    // explicit permanent-rejection code).
    expect(result.permanentlyRejected).toEqual(['tok-b']);
  });

  it('does not prune a token whose error has no details at all', async () => {
    const fetchSpy = vi.fn(async () =>
      jsonResponse({ data: [{ status: 'error', message: 'unknown failure' }] }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    const result = await backend.send(['tok-a'], { title: 't', body: 'b' });
    expect(result.failed).toEqual(['tok-a']);
    expect(result.reasons).toEqual({ 'tok-a': 'unknown failure' });
    expect(result.permanentlyRejected).toEqual([]);
  });

  it('throws when the Expo push API returns a non-2xx status', async () => {
    const fetchSpy = vi.fn(async () => new Response('bad request', { status: 400 }));
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    await expect(backend.send(['tok-a'], { title: 't', body: 'b' })).rejects.toThrow(/400/);
  });
});

describe('ExpoPushBackend.send — chunking', () => {
  it('splits more than 100 tokens across multiple requests', async () => {
    const tokens = Array.from({ length: 150 }, (_, i) => `tok-${i}`);
    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => {
      const messages = JSON.parse(init.body as string) as Array<{ to: string }>;
      return jsonResponse({ data: messages.map(() => ({ status: 'ok', id: 'x' })) });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const backend = new ExpoPushBackend();
    const result = await backend.send(tokens, { title: 't', body: 'b' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const firstChunk = JSON.parse(
      (fetchSpy.mock.calls[0] as [string, RequestInit])[1].body as string,
    ) as Array<{ to: string }>;
    const secondChunk = JSON.parse(
      (fetchSpy.mock.calls[1] as [string, RequestInit])[1].body as string,
    ) as Array<{ to: string }>;
    expect(firstChunk).toHaveLength(100);
    expect(secondChunk).toHaveLength(50);
    expect(result.delivered).toBe(150);
  });
});

describe('ExpoPushBackend.send — channels', () => {
  it('puts an ordinary push on the app messages channel, not the OS fallback channel', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse({ data: [{ status: 'ok', id: 't1' }] }));
    await new ExpoPushBackend({ fetchImpl: fetchSpy as unknown as typeof fetch }).send(
      ['ExponentPushToken[a]'],
      { title: 't', body: 'b' },
    );
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const [message] = JSON.parse(init.body as string) as Array<{ channelId?: string }>;
    expect(message?.channelId).toBe(MESSAGES_CHANNEL_ID);
    expect(MESSAGES_CHANNEL_ID).toBe('patch_messages_v2');
  });
});

describe('ExpoPushBackend.send — permanent rejections at send time', () => {
  it.each(['DeviceNotRegistered', 'InvalidCredentials'])('marks %s permanent', async (error) => {
    const fetchSpy = vi.fn(async () =>
      jsonResponse({ data: [{ status: 'error', message: 'x', details: { error } }] }),
    );
    const result = await new ExpoPushBackend({
      fetchImpl: fetchSpy as unknown as typeof fetch,
    }).send(['ExponentPushToken[a]'], { title: 't', body: 'b' });
    expect(result.permanentlyRejected).toEqual(['ExponentPushToken[a]']);
    expect(result.reasons).toEqual({ 'ExponentPushToken[a]': error });
    expect(result.receipts).toBeUndefined();
  });
});

describe('ExpoPushBackend.send — receipts', () => {
  const A = 'ExponentPushToken[a]';
  const B = 'ExponentPushToken[b]';
  function backendWith(receiptResponses: unknown[]) {
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.endsWith('/send')) {
        return jsonResponse({
          data: [
            { status: 'ok', id: 'id-a' },
            { status: 'ok', id: 'id-b' },
          ],
        });
      }
      return jsonResponse(receiptResponses.shift());
    });
    const backend = new ExpoPushBackend({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      receiptDelayMs: 0,
    });
    return { backend, fetchSpy };
  }
  const push = (b: ExpoPushBackend) => b.send([A, B], { title: 't', body: 'b' });

  it('reports a failed receipt with its token, reason and whether it is permanent', async () => {
    const { backend, fetchSpy } = backendWith([
      {
        data: {
          'id-a': { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } },
          'id-b': { status: 'ok' },
        },
      },
    ]);
    const result = await push(backend);
    await expect(result.receipts).resolves.toEqual([
      { token: A, reason: 'DeviceNotRegistered', permanent: true },
    ]);
    const [url, init] = fetchSpy.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe('https://exp.host/--/api/v2/push/getReceipts');
    expect(JSON.parse(init.body as string)).toEqual({ ids: ['id-a', 'id-b'] });
  });

  it('treats other receipt errors as not permanent', async () => {
    const { backend } = backendWith([
      {
        data: {
          'id-a': { status: 'error', details: { error: 'MessageRateExceeded' } },
          'id-b': { status: 'ok' },
        },
      },
    ]);
    const result = await push(backend);
    await expect(result.receipts).resolves.toEqual([
      { token: A, reason: 'MessageRateExceeded', permanent: false },
    ]);
  });

  it('asks again once for receipts that are not ready yet', async () => {
    const { backend, fetchSpy } = backendWith([
      { data: { 'id-b': { status: 'ok' } } },
      { data: { 'id-a': { status: 'error', details: { error: 'InvalidCredentials' } } } },
    ]);
    const result = await push(backend);
    await expect(result.receipts).resolves.toEqual([
      { token: A, reason: 'InvalidCredentials', permanent: true },
    ]);
    const [, retry] = fetchSpy.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(retry.body as string)).toEqual({ ids: ['id-a'] });
  });

  it('reports a receipt that never appears', async () => {
    const { backend } = backendWith([{ data: { 'id-b': { status: 'ok' } } }, { data: {} }]);
    const result = await push(backend);
    await expect(result.receipts).resolves.toEqual([
      { token: A, reason: 'receipt not available from Expo', permanent: false },
    ]);
  });

  it('rejects when the receipts API errors', async () => {
    const fetchSpy = vi.fn(async (url: string) =>
      url.endsWith('/send')
        ? jsonResponse({ data: [{ status: 'ok', id: 'id-a' }] })
        : new Response('boom', { status: 500 }),
    );
    const backend = new ExpoPushBackend({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      receiptDelayMs: 0,
    });
    const result = await backend.send([A], { title: 't', body: 'b' });
    await expect(result.receipts).rejects.toThrow(/receipts API returned 500/);
  });
});
