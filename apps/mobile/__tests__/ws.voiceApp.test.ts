// Patch Voice on the socket (spec/07 § Voice-only app → What its credential can do):
// it follows only the chat it is calling and never asks for history.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as Application from 'expo-application';
import { resetWs } from '../src/api/ws';
import { createMobileConnection } from '../src/connection';
import { saveCredential, store } from '../src/lib/credential';
import { type Connection, useChatStore } from '@patch/client';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { useVoiceStore } from '../src/stores/voiceStore';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';

const setId = (id: string): void =>
  (Application as unknown as { __setApplicationId(id: string): void }).__setApplicationId(id);
const authOk = {
  type: 'auth.ok',
  protocol: WIRE_PROTOCOL_VERSION,
  accountId: 'a',
  surfaceId: 's',
  hosts: [],
  accountFeed: true,
};
const sent = (type: string): Array<Record<string, unknown>> =>
  FakeWebSocket.last()
    .sent.map((s) => JSON.parse(s as string) as Record<string, unknown>)
    .filter((f) => f['type'] === type);
const session = (chatId: string) => ({
  callId: 'c',
  sessionId: '',
  chatId,
  audioUrl: '',
  startedAt: 1,
});

function connect(): Connection {
  const ws = createMobileConnection();
  ws.connect();
  FakeWebSocket.last().emitOpen();
  FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
  return ws;
}

beforeEach(() => {
  installFakeWebSocket();
  vi.useFakeTimers();
  saveCredential('a.b.c');
  store().remove('patch.feedPos');
  useChatStore.getState()._reset();
  useVoiceStore.setState({ activeSession: null });
  setId('dev.patchhq.voice');
});

afterEach(() => {
  resetWs();
  vi.useRealTimers();
  restoreWebSocket();
  setId('dev.patchhq.app');
});

describe('Patch Voice on the account feed', () => {
  it('follows nothing, then only the chat being called, and never the open or recent chats', () => {
    useActiveChatStore.setState({ activeChatId: 'open' });
    const ws = connect();
    expect(sent('feed.resume')[0]!['follow']).toEqual([]);
    useVoiceStore.setState({ activeSession: session('called') });
    vi.advanceTimersByTime(400);
    expect(sent('feed.follow')[0]!['follow']).toEqual([{ chatId: 'called', after: -1 }]);
    useVoiceStore.setState({ activeSession: null });
    vi.advanceTimersByTime(400);
    expect(sent('feed.follow')[1]!['follow']).toEqual([]);
    ws.close();
  });

  it('never asks for history', () => {
    const ws = connect();
    useActiveChatStore.setState({ activeChatId: 'c1' });
    ws.requestHistory('c1');
    ws.requestHistory('c1', { force: true });
    ws.loadEarlier('c1');
    expect(sent('chat.history_request')).toEqual([]);
    ws.close();
  });
});

describe('the phone app, for comparison', () => {
  it('follows the open chat, whatever call is on the line', () => {
    setId('dev.patchhq.app');
    useActiveChatStore.setState({ activeChatId: 'c1' });
    const ws = connect();
    expect(sent('feed.resume')[0]!['follow']).toEqual([{ chatId: 'c1', after: -1 }]);
    useVoiceStore.setState({ activeSession: session('other') });
    vi.advanceTimersByTime(400);
    expect(sent('feed.follow')).toEqual([]);
    ws.close();
  });
});

describe('Patch Voice settings', () => {
  it('reads the settings again after a reconnect, since the server pushes none', async () => {
    const { useSettingsStore } = await import('../src/stores/settingsStore');
    const load = vi.spyOn(useSettingsStore.getState(), 'load').mockResolvedValue();
    useSettingsStore.setState({ load });
    const ws = connect();
    expect(load).not.toHaveBeenCalled();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    expect(load).toHaveBeenCalledTimes(1);
    ws.close();
  });
});
