import { describe, expect, it } from 'vitest';
import { isVoiceAppAddress, voiceAppView } from '../src/voice-app-allowed.js';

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
      'call.refused',
      'call.set',
      'feed.reset',
    ]) {
      expect(ev({ type }), type).not.toBeNull();
    }
    for (const type of [
      'composer_draft.list',
      'tasks.state',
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
