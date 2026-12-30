// What the calling host does when it reaches a chat, or starts one, through the server: `patch_peek`,
// `patch_reply`, `patch_stop` and the rest share one relay, `patch_spawn` has its own wording. The asking and
// waiting is `ServerAsks` (server-asks.test.ts); this is what each tool makes of the answer, the link going
// away, and the time it waits.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { createRemoteHost } from '../src/link/remoteHost.js';
import { RemoteRelayError, REMOTE_RELAY_TIMEOUT_MS } from '../src/remote-relay.js';
import { RemoteSpawnError } from '../src/control/errors.js';
import { serverAsksRig } from './helpers/server-asks.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(o: { online?: boolean } = {}) {
  const rig = serverAsksRig({ ...o });
  const remote = createRemoteHost({
    asks: rig.asks,
    hostId: 'h1',
    configuredServerUrl: 'https://patch.example',
    logger: pino({ level: 'silent' }),
    isRestricted: () => false,
  });
  const idOf = (at = rig.sent.length - 1): string =>
    (rig.sent[at] as { requestId: string }).requestId;
  return { ...rig, remote, idOf };
}

const peek = { sourceChatId: 'mgr', targetChatId: 'chat-remote' };

describe('a relayed call', () => {
  it('carries the request id the answer must echo, and returns the answer’s result', async () => {
    const t = setup();
    const p = t.remote.peekFromServer(peek, {});
    expect(t.sent[0]).toMatchObject({ type: 'patch.peek.request', ...peek });
    t.deliver({
      type: 'patch.peek.response',
      requestId: t.idOf(),
      ok: true,
      result: { chat_state: { chatId: 'chat-remote' } },
    });
    await expect(p).resolves.toEqual({ chat_state: { chatId: 'chat-remote' } });
  });

  it('rejects on a refusal, naming its code and reason', async () => {
    const t = setup();
    const p = t.remote.peekFromServer(peek, {});
    t.deliver({
      type: 'patch.peek.response',
      requestId: t.idOf(),
      ok: false,
      error: { code: 'chat_not_found', message: 'no such chat: chat-remote' },
    });
    await expect(p).rejects.toBeInstanceOf(RemoteRelayError);
    await p.catch((err: RemoteRelayError) => {
      expect(err.code).toBe('chat_not_found');
      expect(err.message).toBe('no such chat: chat-remote');
    });
  });

  it('a refusal with no reason still fails, worded as such', async () => {
    const t = setup();
    const p = t.remote.peekFromServer(peek, {});
    t.deliver({ type: 'patch.peek.response', requestId: t.idOf(), ok: false });
    await expect(p).rejects.toThrow(/without a reason/);
  });

  it('keeps two calls in flight apart', async () => {
    const t = setup();
    const a = t.remote.peekFromServer({ ...peek, targetChatId: 'chat-a' }, {});
    const b = t.remote.peekFromServer({ ...peek, targetChatId: 'chat-b' }, {});
    const result = (chatId: string) => ({ chat_state: { chatId } });
    t.deliver({
      type: 'patch.peek.response',
      requestId: t.idOf(1),
      ok: true,
      result: result('chat-b'),
    });
    t.deliver({
      type: 'patch.peek.response',
      requestId: t.idOf(0),
      ok: true,
      result: result('chat-a'),
    });
    await expect(a).resolves.toEqual(result('chat-a'));
    await expect(b).resolves.toEqual(result('chat-b'));
  });

  it('an expiry is a loud error, and a late answer settles nothing', async () => {
    const t = setup();
    const p = t.remote.peekFromServer(peek, {});
    const failed = expect(p).rejects.toMatchObject({
      code: 'sdk_error',
      message: /did not answer/,
    });
    await vi.advanceTimersByTimeAsync(REMOTE_RELAY_TIMEOUT_MS + 1);
    await failed;
    expect(() =>
      t.deliver({ type: 'patch.peek.response', requestId: t.idOf(), ok: true, result: {} }),
    ).not.toThrow();
  });

  it('with the link down, fails at once and sends nothing', async () => {
    const t = setup({ online: false });
    await expect(t.remote.peekFromServer(peek, {})).rejects.toMatchObject({
      code: 'host_not_registered',
      message: /link to the Patch server is down/,
    });
    expect(t.sent).toEqual([]);
  });

  it('after an unexplained drop, keeps waiting: the answer may come on the next link', async () => {
    const t = setup();
    const p = t.remote.peekFromServer(peek, {});
    t.drop();
    t.setOnline(true);
    t.deliver({
      type: 'patch.peek.response',
      requestId: t.idOf(),
      ok: true,
      result: { events: [] },
    });
    await expect(p).resolves.toEqual({ events: [] });
  });

  it('after the server said it was restarting, fails at once: that answer is lost', async () => {
    const t = setup();
    const p = t.remote.peekFromServer(peek, {});
    t.drop('server-restart');
    await expect(p).rejects.toMatchObject({
      code: 'host_not_registered',
      message: /dropped before the answer came/,
    });
  });

  it('a reply waits as long as the chat takes, and ends with any drop', async () => {
    const t = setup();
    const reply = () => t.remote.replyFromServer({ ...peek, localId: 'L1' }, {});
    const answered = reply();
    await vi.advanceTimersByTimeAsync(REMOTE_RELAY_TIMEOUT_MS * 20);
    t.deliver({
      type: 'patch.reply.response',
      requestId: t.idOf(),
      ok: true,
      result: { text: 'done' },
    });
    await expect(answered).resolves.toBe('done');

    const dropped = reply();
    t.drop();
    await expect(dropped).rejects.toMatchObject({ code: 'host_not_registered' });
  });

  it('turns a send_to answer into its delivery', async () => {
    const t = setup();
    const p = t.remote.sendToViaServer(
      { ...peek, message: 'hi', localId: 'L', revealTarget: false },
      {},
    );
    t.deliver({
      type: 'patch.send_to.response',
      requestId: t.idOf(),
      ok: true,
      queued: true,
      held: { hostName: 'laptop' },
    });
    await expect(p).resolves.toEqual({
      queued: true,
      targetWasArchived: false,
      held: { hostName: 'laptop' },
    });
  });

  it('holds a signing request made while the link is down, and sends it when the link is back', async () => {
    const t = setup({ online: false });
    const signed = t.remote.webBotAuth.sign('https://example.com/page');
    expect(t.sent).toHaveLength(1);
    t.setOnline(true);
    t.deliver({
      type: 'web_bot_auth.sign_response',
      requestId: t.idOf(),
      hostId: 'h1',
      ok: true,
      result: { headers: { Signature: 's' } },
    });
    await expect(signed).resolves.toEqual({ Signature: 's' });
  });
});

describe('patch_spawn', () => {
  const spawn = { host: 'host-b', sourceChatId: 'mgr', folder: '/work/qa' };

  it('sends a patch.spawn carrying the request id, and returns the chat made', async () => {
    const t = setup();
    const p = t.remote.spawnViaServer({ ...spawn, prompt: 'hi' });
    expect(t.sent[0]).toEqual({
      type: 'patch.spawn',
      sourceChatId: 'mgr',
      hostId: 'host-b',
      folder: '/work/qa',
      prompt: 'hi',
      requestId: t.idOf(),
    });
    t.deliver({ type: 'patch.spawn.response', requestId: t.idOf(), ok: true, chatId: 'chat-new' });
    await expect(p).resolves.toEqual({ chatId: 'chat-new' });
  });

  it('sends no model when none was named: the target takes its own last-used', async () => {
    const t = setup();
    void t.remote.spawnViaServer(spawn).catch(() => undefined);
    expect(t.sent[0]).not.toHaveProperty('model');
    expect(t.sent[0]).toMatchObject({ prompt: '' });
  });

  it('rejects on a refusal, naming the host and quoting its reason', async () => {
    const t = setup();
    const p = t.remote.spawnViaServer({ ...spawn, host: 'host-logged-out' });
    t.deliver({
      type: 'patch.spawn.response',
      requestId: t.idOf(),
      ok: false,
      error: {
        code: 'no_model_catalogue',
        message: 'host host-logged-out has never read a model catalogue',
      },
    });
    await expect(p).rejects.toBeInstanceOf(RemoteSpawnError);
    await p.catch((err: RemoteSpawnError) => {
      expect(err.code).toBe('no_model_catalogue');
      expect(err.message).toContain('host-logged-out');
      expect(err.message).toContain('never read a model catalogue');
    });
  });

  it('fails a success that names no chat rather than inventing one', async () => {
    const t = setup();
    const p = t.remote.spawnViaServer(spawn);
    t.deliver({ type: 'patch.spawn.response', requestId: t.idOf(), ok: true });
    await expect(p).rejects.toThrow(/without naming the chat/);
  });

  it('a refusal with no reason still fails, never a success by omission', async () => {
    const t = setup();
    const p = t.remote.spawnViaServer(spawn);
    t.deliver({ type: 'patch.spawn.response', requestId: t.idOf(), ok: false });
    await expect(p).rejects.toThrow(/without a reason/);
  });

  it('an expiry names the host and says the chat may exist', async () => {
    const t = setup();
    const p = t.remote.spawnViaServer(spawn);
    const failed = expect(p).rejects.toThrow(
      /host host-b did not answer within 30s.*may or may not/,
    );
    await vi.advanceTimersByTimeAsync(30_001);
    await failed;
  });

  it('after the server said it was restarting, fails at once and says the chat may exist', async () => {
    const t = setup();
    const p = t.remote.spawnViaServer(spawn);
    t.drop('server-restart');
    await expect(p).rejects.toThrow(/dropped.*may or may not/);
  });

  it('with the link down, fails at once and sends nothing', async () => {
    const t = setup({ online: false });
    await expect(t.remote.spawnViaServer(spawn)).rejects.toMatchObject({
      code: 'host_not_registered',
    });
    expect(t.sent).toEqual([]);
  });

  it('a chat that was restricted spawns a restricted chat', async () => {
    const rig = serverAsksRig();
    const remote = createRemoteHost({
      asks: rig.asks,
      hostId: 'h1',
      configuredServerUrl: 'https://patch.example',
      logger: pino({ level: 'silent' }),
      isRestricted: (chatId) => chatId === 'mgr',
    });
    void remote.spawnViaServer(spawn).catch(() => undefined);
    expect(rig.sent[0]).toMatchObject({ restricted: true });
  });
});
