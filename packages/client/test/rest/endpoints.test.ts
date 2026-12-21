// The wire contract of every endpoint: what it sends. A change to a route shows here first.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { linkWait, signalLinkBack } from '@patch/wire';
import { api, configureClient } from '../../src/index.js';
import { platformBase } from '../memory.js';

const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  configureClient({
    ...platformBase,
    credential: { ...platformBase.credential, load: () => 'jwt' },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = typeof init.body === 'string' ? ` ${init.body}` : init.body ? ' <form>' : '';
      calls.push(`${init.method} ${url.replace('https://patch.test', '')}${body}`);
      return new Response(JSON.stringify(REPORT), { headers: { 'x-patch-doc-path': 'a/b.docx' } });
    }),
  );
});

const REPORT = { checkedAt: '', server: { version: '' }, drift: [], clients: [], hosts: [] };
const AUDIO = { name: 'a.wav', source: new Blob(['x']) };
const FILE = { name: 'a.png', source: new Blob(['x']) };

/** The arguments an endpoint is called with here, where a plain string will not do. */
const args: Record<string, unknown[]> = {
  uploadAttachment: ['c', FILE],
  uploadNewChatDraftAttachment: ['d', FILE],
  voiceNote: ['c', AUDIO],
  voiceTranscribe: [AUDIO],
  voiceTurnCheck: [AUDIO],
  voiceDirect: ['/api/voice/direct/x', {}],
  webhookRequests: [{ address: 'a' }],
  callCommand: [{ requestId: 'r', op: 'end', callId: 'k' }],
  backgroundTaskStats: ['c', ['t1', 't2']],
  searchChats: ['q', { exclude: [], signal: new AbortController().signal }],
  listDoneReports: [1700000000000, 20],
};

describe('every endpoint', () => {
  it('sends what the server expects', async () => {
    const endpoints = Object.entries(api).filter(([name]) => name !== 'voiceDirectStream') as [
      string,
      (...a: unknown[]) => Promise<unknown>,
    ][];
    for (const [name, call] of endpoints) {
      const given = args[name] ?? Array.from({ length: call.length }, () => 'x');
      await call(...given).catch((e: unknown) => {
        throw new Error(`${name}: ${(e as Error).message}`);
      });
    }
    expect(calls).toMatchSnapshot();
  });
});

describe('the options an endpoint takes', () => {
  it('shape what is sent', async () => {
    const signal = new AbortController().signal;
    await api.listChats();
    await api.listChats({ snoozed: 'include' });
    await api.searchChats('q', { exclude: ['archived'], signal });
    await api.queryChats({} as never, signal);
    await api.queryChats({} as never);
    await api.addAccount('claude-code', { apiKey: 'k', label: 'L' });
    await api.addAccount('claude-code', { apiKey: 'k' });
    await api.addAcpAccount('a', 'k');
    await api.revoke();
    await api.revoke('s1');
    await api.surfacePairStart(true);
    await api.surfacePairStart();
    await api.getChatArtifacts('c', true);
    await api.getChatArtifacts('c');
    await api.getDelegateHistory('p', 'd', 4);
    await api.getDelegateHistory('p', 'd');
    await api.chatContext('c', 7);
    await api.chatContext('c');
    await api.listDoneReports();
    await api.rotateChat('c', { carry: false });
    await api.rotateChat('c');
    await api.snoozeChat('c', 5);
    await api.snoozeChat('c', 5, 'set');
    await api.snoozeChat('c', 5, 'set', true);
    await api.serverMoveStart('h', true);
    await api.serverMoveStart('h', false);
    await api.browseFolders('h');
    await api.browseFolders('h', '/d');
    await api.hostFilesList('h');
    await api.hostFilesList('h', '/p', { recursive: true, maxEntries: 9 });
    await api.webhookRequests({ group: 'g' }, { filter: 'f', since: 3 });
    await api.runJob('j', { name: 'draft' });
    await api.runJob('j');
    await api.settings(signal);
    await api.settings();
    expect(calls).toMatchSnapshot();
  });

  it('turn a host’s refusal of a direct call into its own error', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('{"message":"quota","retryAfterMs":3}', { status: 429 }),
    );
    await expect(api.voiceDirect('/api/voice/direct/x', {})).rejects.toMatchObject({
      message: 'quota',
      retryAfterMs: 3,
    });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(api.voiceDirect('/api/voice/direct/x', {})).rejects.toMatchObject({ status: 500 });
  });

  it('stream a direct call’s reply line by line', async () => {
    const body = new Response('{"a":1}\n{"b":2}\n');
    vi.mocked(fetch).mockResolvedValueOnce(body);
    const lines: unknown[] = [];
    for await (const line of api.voiceDirectStream(
      '/api/voice/direct/speak',
      {},
      new AbortController().signal,
    ))
      lines.push(line);
    expect(lines).toEqual([{ a: 1 }, { b: 2 }]);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null));
    await expect(
      api.voiceDirectStream('/api/voice/direct/speak', {}, new AbortController().signal).next(),
    ).rejects.toThrow('cannot read a streamed answer');
  });

  it('hand back an exported document with the name and warnings the host sent', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('bytes', {
        headers: { 'x-patch-doc-path': 'out/a.docx', 'x-patch-doc-warnings': '["w"]' },
      }),
    );
    const out = await api.exportDoc('c', 'a.md', 'docx');
    expect(out).toMatchObject({ filename: 'a.docx', warnings: ['w'] });
    expect(new TextDecoder().decode(out.bytes)).toBe('bytes');
    vi.mocked(fetch).mockResolvedValueOnce(new Response('bytes'));
    await expect(api.exportDoc('c', 'a.md', 'pdf')).rejects.toThrow('the host named no file');
  });
});

describe('a voice upload', () => {
  const answer = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });

  it('waits for the link when the server cannot be reached, and sends again when it is back', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(answer({ ok: true, transcript: 'hi' }));
    const done = api.voiceTranscribe(AUDIO);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(linkWait.get()).toBe(true);
    signalLinkBack();
    await expect(done).resolves.toMatchObject({ transcript: 'hi' });
    expect(linkWait.get()).toBe(false);
    vi.useRealTimers();
  });

  it('tries an unexplained 5xx three times, then fails', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(async () => answer({ error: 'boom' }, 500));
    const settled = expect(api.voiceNote('c', AUDIO)).rejects.toMatchObject({ status: 500 });
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
    expect(fetch).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('fails at once on a 4xx', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(answer({ error: 'bad audio' }, 400));
    await expect(api.voiceTranscribe(AUDIO)).rejects.toMatchObject({ status: 400 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
