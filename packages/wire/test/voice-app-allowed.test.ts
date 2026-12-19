import { describe, expect, it } from 'vitest';
import {
  VOICE_APP_ALLOWED,
  isVoiceAppAddress,
  voiceAppMayCall,
  voiceAppMaySend,
  voiceAppView,
} from '../src/voice-app-allowed.js';

describe('VOICE_APP_ALLOWED http', () => {
  it('allows calls, reads and its own session', () => {
    expect(voiceAppMayCall('GET', '/api/auth/me')).toBe(true);
    expect(voiceAppMayCall('post', '/api/voice/token')).toBe(true);
    expect(voiceAppMayCall('POST', '/api/voice/direct/turn')).toBe(true);
    expect(voiceAppMayCall('GET', '/api/chats')).toBe(true);
    expect(voiceAppMayCall('GET', '/api/chats/:id')).toBe(true);
    expect(voiceAppMayCall('GET', '/api/settings/shared')).toBe(true);
    expect(voiceAppMayCall('GET', '/api/download/:name')).toBe(true);
  });

  it('matches the method as well as the route', () => {
    expect(voiceAppMayCall('GET', '/api/voice/token')).toBe(false);
    expect(voiceAppMayCall('PATCH', '/api/settings/shared')).toBe(false);
    expect(voiceAppMayCall('DELETE', '/api/chats/:id')).toBe(false);
    expect(voiceAppMayCall('POST', '/api/chats')).toBe(false);
  });

  it('refuses everything else, and a route it cannot name', () => {
    for (const route of [
      '/api/chats/:id/send-to',
      '/api/chats/:id/history',
      '/api/auth/pair/start',
      '/api/jobs',
      '/api/providers/keys/:keyId',
      '/api/hosts/:hostId',
      '/api/voice/note',
    ]) {
      expect(voiceAppMayCall('GET', route)).toBe(false);
      expect(voiceAppMayCall('POST', route)).toBe(false);
    }
    expect(voiceAppMayCall('GET', undefined)).toBe(false);
  });

  it('allows the wildcard app route only for the speech models', () => {
    expect(voiceAppMayCall('GET', '/app/*', '/app/models/smart_turn.onnx')).toBe(true);
    expect(voiceAppMayCall('GET', '/app/*', '/app/assets/index.js')).toBe(false);
    expect(voiceAppMayCall('GET', '/app/*')).toBe(false);
  });

  it('allows the speech models through the API, for a phone behind an entrance with no web UI', () => {
    expect(voiceAppMayCall('GET', '/api/models/:name')).toBe(true);
  });

  it('lists no duplicates', () => {
    const keys = VOICE_APP_ALLOWED.http.map((r) => `${r.method} ${r.route}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('VOICE_APP_ALLOWED frames', () => {
  it('allows calls, presence and following a chat', () => {
    for (const t of [
      'hello',
      'surface.heartbeat',
      'surface.input',
      'chat.focus_change',
      'surface.speech_engines',
      'call.command',
      'voice.end_call_request',
      'feed.resume',
      'feed.follow',
    ]) {
      expect(voiceAppMaySend(t)).toBe(true);
    }
  });

  it('refuses typed messages, spawns, history and the rest', () => {
    for (const t of [
      'chat.input',
      'chat.spawn_request',
      'chat.stop_request',
      'chat.continue_request',
      'chat.unqueue_request',
      'chat.permission_response',
      'chat.history_request',
      'composer_draft.set',
      'host.rename',
      'chat.call_response',
    ]) {
      expect(voiceAppMaySend(t)).toBe(false);
    }
  });
});

describe('isVoiceAppAddress', () => {
  it('takes empty, https and loopback http', () => {
    expect(isVoiceAppAddress('')).toBe(true);
    expect(isVoiceAppAddress('https://voice.example.com')).toBe(true);
    expect(isVoiceAppAddress('https://voice.example.com:8443/')).toBe(true);
    expect(isVoiceAppAddress('http://127.0.0.1:3970')).toBe(true);
    expect(isVoiceAppAddress('http://localhost:3970')).toBe(true);
  });

  it('refuses other http, other schemes, credentials and junk', () => {
    expect(isVoiceAppAddress('http://voice.example.com')).toBe(false);
    expect(isVoiceAppAddress('ftp://voice.example.com')).toBe(false);
    expect(isVoiceAppAddress('https://user:pw@voice.example.com')).toBe(false);
    expect(isVoiceAppAddress('voice.example.com')).toBe(false);
    expect(isVoiceAppAddress(' ')).toBe(false);
  });
});

describe('voiceAppView', () => {
  const none = new Set<string>();
  const ev = (e: Record<string, unknown>) => voiceAppView(e, none);

  it('passes the events it lists and drops the rest', () => {
    for (const type of [
      'auth.ok',
      'host.online',
      'host.offline',
      'call.ack',
      'voice.calls',
      'feed.reset',
    ]) {
      expect(ev({ type }), type).not.toBeNull();
    }
    for (const type of [
      'composer_draft.list',
      'tasks.state',
      'host.delegate_entry',
      'notifications.changed',
      'cards.changed',
      'timers.changed',
      'settings.changed',
      'view_position.updated',
      'new_chat_draft.list',
      'folders.list',
    ]) {
      expect(ev({ type }), type).toBeNull();
    }
  });

  it("passes a chat's own events only while it is followed", () => {
    const e = { type: 'chat.message', chatId: 'c1', content: 'words' };
    expect(voiceAppView(e, none)).toBeNull();
    expect(voiceAppView(e, new Set(['c2']))).toBeNull();
    expect(voiceAppView(e, new Set(['c1']))).toEqual(e);
  });

  it('cuts a chat row to the list and leaves out the words in a call record', () => {
    const state = voiceAppView(
      {
        type: 'chat.state',
        chatId: 'c',
        lastUpdated: 1,
        lastMessagePreview: 'x',
        goalSet: {},
        chatStatus: { state: 'idle', since: 1, message: 'm' },
      },
      none,
    );
    expect(state).toEqual({
      type: 'chat.state',
      chatId: 'c',
      lastUpdated: 1,
      chatStatus: { state: 'idle', since: 1 },
    });
    const rec = voiceAppView(
      { type: 'call.record', record: { callId: 'a', message: 'why' } },
      none,
    );
    expect(rec).toEqual({ type: 'call.record', record: { callId: 'a' } });
  });

  it('lets a refusal through, and no other error', () => {
    expect(ev({ type: 'chat.error', chatId: 'x', error: { code: 'forbidden' } })).not.toBeNull();
    expect(ev({ type: 'chat.error', chatId: 'x', error: { code: 'internal' } })).toBeNull();
  });
});
