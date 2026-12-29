// The shared call core, driven through a fake engine: what every provider
// gets from VoiceCall without writing it again.

import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { DEFAULT_VOICE_INSTRUCTIONS } from '@patch/wire';
import type { AudioEvent } from '@patch/wire/audio';
import type { EngineAdapter } from '../src/audio/engineAdapter.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import { ChatLookupError } from '../src/audio/chatLookup.js';
import { NOBODY_ASKED } from '../src/audio/deviceVoice.js';
import { MANAGER_QUICK_TOOLS } from '../src/audio/managerVoice.js';
import type { SessionInit } from '../src/audio/session.js';
import { VoiceCall, type CallDeps } from '../src/audio/voiceCall.js';
import { fakeVoiceAgentLink, emptyToolbox } from './helpers/fakeVoiceAgentLink.js';

const init: SessionInit = {
  sessionId: 'sess-1',
  accountId: 'acct-1',
  surfaceId: 'surf-1',
  surfaceKind: 'web',
  chatId: 'chat-1',
  role: 'voice-call',
};

class FakeAdapter implements EngineAdapter {
  readonly label = 'fake';
  readonly errorCode = 'gemini_unavailable' as const;
  sent: string[] = [];
  beats = 0;
  idle = true;
  failure = new Error('could not open');
  opened: Promise<void> = Promise.resolve();
  closes = 0;
  constructor(readonly host: VoiceCall) {}
  open = vi.fn(async () => {
    await this.opened;
    this.host.markReady();
  });
  openFailed = (err: Error): string => `failed to open: ${err.message}`;
  takeMic = (pcm: Int16Array) => () => {
    this.sent.push(`mic:${pcm.length}`);
  };
  keepaliveBeat = (): void => {
    this.beats += 1;
  };
  speakAbout = (text: string): void => {
    this.sent.push(`say:${text}`);
  };
  isIdle = (): boolean => this.idle;
  reloadTools = (): null => null;
  interruptReply = (): void => undefined;
  speak = async (): Promise<void> => undefined;
  injectTranscript = async (): Promise<void> => undefined;
  close = (): void => {
    this.closes += 1;
  };
  engineCosting = (): never => {
    throw new Error('not used');
  };
}

function setup(over: Partial<CallDeps> = {}) {
  const events: AudioEvent[] = [];
  const timeline = { beginTurn: vi.fn(() => ({ set: vi.fn(), finish: vi.fn() })) };
  const { link } = fakeVoiceAgentLink();
  const onFatal = vi.fn();
  const onSessionEnded = vi.fn();
  const deps: CallDeps = {
    logger: pino({ level: 'silent' }),
    sendAudio: (ev) => events.push(ev),
    sendBinary: vi.fn(),
    timeline,
    link,
    toolbox: emptyToolbox(),
    instructions: DEFAULT_VOICE_INSTRUCTIONS,
    onFatal,
    onSessionEnded,
    ...over,
  };
  let adapter!: FakeAdapter;
  const call = new VoiceCall(init, deps, (host) => (adapter = new FakeAdapter(host)));
  const errors = (): AudioEvent[] => events.filter((e) => e.type === 'audio.error');
  return { call, adapter, events, errors, onFatal, onSessionEnded, deps };
}

describe('VoiceCall — what every engine gets', () => {
  test('the mode, the chat and the state the surface sees', () => {
    const { call, events } = setup();
    expect(call.getMode()).toBe('call');
    call.setMode('hands-free');
    expect(call.getMode()).toBe('hands-free');
    call.setFocus('chat-2');
    expect(call.getCurrentChatId()).toBe('chat-2');
    call.setState('listening');
    call.setState('listening');
    expect(events.filter((e) => e.type === 'audio.state')).toHaveLength(1);
    expect(call.getState()).toBe('listening');
  });

  test('a provider refusing setup before the engine awaits it ends the call, not the host', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { call, adapter, onFatal } = setup();
      let readChat!: () => void;
      adapter.open.mockImplementation(async () => {
        const configured = call.awaitSetup();
        await new Promise<void>((r) => (readChat = r));
        await configured;
      });
      call.onSessionStart();
      call.setupFailed(new Error('no credits remaining'));
      await new Promise((r) => setImmediate(r));
      readChat();
      await vi.waitFor(() => expect(onFatal).toHaveBeenCalled());
      expect(onFatal.mock.calls[0]![0]).toContain('no credits remaining');
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  test('mic frames before the engine is ready are sent in order once it is, and counted', async () => {
    const { call, adapter } = setup();
    let ready!: () => void;
    adapter.opened = new Promise<void>((resolve) => (ready = resolve));
    call.onSessionStart();
    await call.onMicFrame(new Int16Array(16000));
    await call.onMicFrame(new Int16Array(0));
    await call.onMicFrame(new Int16Array(8000));
    expect(adapter.sent).toEqual([]);
    ready();
    await vi.waitFor(() => expect(call.live).toBe(true));
    expect(adapter.sent).toEqual(['mic:16000', 'mic:8000']);
    await call.onMicFrame(new Int16Array(4));
    expect(adapter.sent.at(-1)).toBe('mic:4');
    expect(call.stats()).toMatchObject({ micFrames: 4, micSeconds: 1.5, turns: 0 });
  });

  test('the engine opens once, and a repeated start does nothing', () => {
    const { call, adapter } = setup();
    call.onSessionStart();
    call.setState('listening');
    call.onSessionStart();
    expect(adapter.open).toHaveBeenCalledTimes(1);
  });

  test('a failure it cannot recover from is reported once and ends the surface session', () => {
    const { call, errors, onFatal } = setup();
    call.failure.die('it broke');
    call.failure.die('it broke again');
    expect(errors()).toHaveLength(1);
    expect(errors()[0]).toMatchObject({ code: 'gemini_unavailable', message: 'it broke' });
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  test('running out of credits ends the call with the provider named', () => {
    const { call, onFatal } = setup();
    call.failure.dieLimit({ provider: 'gemini' });
    expect(onFatal).toHaveBeenCalledTimes(1);
    call.failure.die('later');
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  test('an engine that cannot open fails the call with its own words; a limit is named', async () => {
    const a = setup();
    a.adapter.open.mockRejectedValueOnce(new Error('no route'));
    a.call.onSessionStart();
    await vi.waitFor(() => expect(a.onFatal).toHaveBeenCalledWith('failed to open: no route'));
    const b = setup();
    b.adapter.open.mockRejectedValueOnce(new ProviderLimitError({ provider: 'gemini' }));
    b.call.onSessionStart();
    await vi.waitFor(() => expect(b.onFatal).toHaveBeenCalledTimes(1));
    expect(b.onFatal.mock.calls[0]![0]).not.toContain('failed to open');
  });

  test('a failure already reported, or a call already closed, is not reported again when open rejects', async () => {
    const { call, adapter, errors } = setup();
    let fail!: (err: Error) => void;
    adapter.open.mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)));
    call.onSessionStart();
    await call.close('hung up');
    fail(new Error('socket gone'));
    await Promise.resolve();
    expect(errors()).toHaveLength(0);
  });

  test('the provider ending its session hands the call on once, with what it still owes', () => {
    const { call, onSessionEnded } = setup();
    call.failure.sessionEnded();
    call.failure.sessionEnded();
    expect(onSessionEnded).toHaveBeenCalledTimes(1);
    expect(onSessionEnded.mock.calls[0]![0]).toMatchObject({ chatId: 'chat-1' });
  });

  test('the keepalive beats only for an engine that has one, and stops on close', async () => {
    vi.useFakeTimers();
    try {
      const { call, adapter } = setup();
      call.onSessionStart();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(adapter.beats).toBe(1);
      await call.close('done');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(adapter.beats).toBe(1);
      expect(adapter.closes).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a push waits for the engine to be quiet, then is spoken about', async () => {
    const { call, adapter } = setup();
    call.onSessionStart();
    await vi.waitFor(() => expect(call.live).toBe(true));
    adapter.idle = false;
    expect(call.pushMessage('the answer')).toBe(true);
    expect(adapter.sent).toEqual([]);
    adapter.idle = true;
    call.call.flush();
    expect(adapter.sent).toEqual(['say:the answer']);
  });

  test('closing makes the replies final, refuses a waiting setup and closes the engine once', async () => {
    const { call, adapter } = setup();
    const waiting = call.awaitSetup();
    const rejected = expect(waiting).rejects.toThrow('session closed');
    call.replies.spoken().append('Half a reply');
    await call.close('hung up');
    await call.close('again');
    await rejected;
    expect(adapter.closes).toBe(1);
    expect(call.closed).toBe(true);
  });
});

describe('VoiceCall — the voice’s reply', () => {
  test('audio goes to the surface as speaking, and a barge-in cuts what was said', () => {
    const { call, events, deps } = setup();
    call.setState('listening');
    call.replies.spoken().append('Hello there, how are you');
    call.playChunk(new Int16Array(2400));
    expect(call.getState()).toBe('speaking');
    expect(deps.sendBinary).toHaveBeenCalledTimes(1);
    expect(call.replyAudible).toBe(true);
    const cut = call.bargeIn();
    expect(cut?.wasCurrent).toBe(true);
    expect(call.getState()).toBe('listening');
    const types = events.map((e) => e.type);
    expect(types).toContain('audio.barge_in');
    expect(events.find((e) => e.type === 'audio.tts_end')).toMatchObject({ bargedIn: true });
    expect(call.bargeIn()).toBeNull();
  });

  test('a finished reply still playing is the one a barge-in cuts', () => {
    const { call } = setup();
    call.replies.spoken().append('A whole reply');
    call.playChunk(new Int16Array(48000));
    call.replies.finish();
    expect(call.replies.playing()).toBe(true);
    expect(call.replies.cut()?.wasCurrent).toBe(false);
  });
});

describe('VoiceCall — the voice’s tools', () => {
  const manager = (quick: (name: string) => Promise<string>) => ({ quick });

  test('a Manager call’s quick tool answers with the tool’s words', async () => {
    const { call } = setup({ manager: manager(async () => 'two chats') });
    expect(await call.callTool(MANAGER_QUICK_TOOLS[0]!.name, {}, { spoken: true })).toEqual({
      result: 'two chats',
      isError: false,
    });
  });

  test('a quick tool that fails answers “That failed” and shows on the call bar, which carries on', async () => {
    const { call, errors } = setup({
      manager: manager(async () => {
        throw new Error('no network');
      }),
    });
    const out = await call.callTool(MANAGER_QUICK_TOOLS[0]!.name, {}, { spoken: true });
    expect(out).toEqual({ result: 'That failed: no network', isError: true });
    expect(errors()[0]).toMatchObject({
      code: 'voice_tool_failed',
      message: `${MANAGER_QUICK_TOOLS[0]!.name} failed: no network`,
    });
  });

  test('a chat that cannot be found is answered, not shown as a failure', async () => {
    const { call, errors } = setup({
      manager: manager(async () => {
        throw new ChatLookupError('there is no chat called Nope');
      }),
    });
    const out = await call.callTool(MANAGER_QUICK_TOOLS[0]!.name, {}, { spoken: true });
    expect(out).toEqual({ result: 'That failed: there is no chat called Nope', isError: false });
    expect(errors()).toHaveLength(0);
  });

  test('a reply nobody asked for may look, and may do nothing', async () => {
    const { call, deps } = setup();
    const unasked = { spoken: false };
    expect(await call.callTool('look_back', { query: 'x' }, unasked)).toMatchObject({
      isError: false,
    });
    for (const name of ['pass_to_agent', 'send_to_chat', 'switch_chat', 'end_call', 'home__Set']) {
      const out = await call.callTool(name, { request: 'x', chat: 'x', message: 'x' }, unasked);
      expect(out, name).toEqual({ result: NOBODY_ASKED, isError: true });
    }
    const { link } = deps;
    for (const did of [link.passToAgent, link.sendToChat, link.switchChat, link.endCall])
      expect(did).not.toHaveBeenCalled();
  });

  test('a tool the call does not have is answered as an error and shown', async () => {
    const { call, errors } = setup();
    expect(await call.callTool('launch_rocket', {}, { spoken: true })).toEqual({
      result: 'There is no tool called launch_rocket.',
      isError: true,
    });
    expect(errors()).toEqual([expect.objectContaining({ code: 'voice_tool_failed' })]);
  });
});
