// A spoken alert on the web/desktop surface keeps a log of what happened and
// sends it to the host just before the session closes (spec/07 § Call logs).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { __setSpeakOpenerForTests, speakInterrupt } from '../lib/speakInterrupt.js';
import type { AudioSessionCallbacks } from '../lib/audioSession.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { clearHosts, reportHost } from './presenceHelpers.js';

interface Sent {
  type: string;
  entries?: { step: string; callId?: string; detail?: string }[];
}

function fakeOpener(): {
  opener: never;
  cb: () => AudioSessionCallbacks;
  sent: Sent[];
  end: ReturnType<typeof vi.fn>;
  speak: ReturnType<typeof vi.fn>;
} {
  let callbacks!: AudioSessionCallbacks;
  const sent: Sent[] = [];
  const end = vi.fn();
  const speak = vi.fn();
  const opener = vi.fn(async (o: { callbacks: AudioSessionCallbacks }) => {
    callbacks = o.callbacks;
    return {
      sessionId: 'sess-1',
      chatId: 'c1',
      speak,
      end,
      send: (f: Sent) => {
        sent.push(f);
        return true;
      },
    };
  });
  return { opener: opener as never, cb: () => callbacks, sent, end, speak };
}

describe('speakInterrupt log', () => {
  beforeEach(() => {
    clearHosts();
    reportHost('h1', {
      hostName: 'the Mac',
      voiceLocal: { whisper: true, parakeet: true, kokoro: true },
    });
    usePresenceStore.getState().setHostOnline('h1', true);
    useChatStore.setState((s) => ({
      chats: { ...s.chats, c1: { ...(s.chats['c1'] ?? {}), hostId: 'h1' } as never },
    }));
    useVoiceStore.getState().endCall?.();
    useUiStore.setState({ errors: [] });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    __setSpeakOpenerForTests(null);
    vi.restoreAllMocks();
  });

  it('sends open, first audio, playback start/end and why it closed, then closes', async () => {
    const f = fakeOpener();
    __setSpeakOpenerForTests(f.opener);
    await speakInterrupt('call-9', 'c1', 'hello');
    expect(f.speak).toHaveBeenCalledWith('hello');
    f.cb().onReplyAudio?.(0);
    f.cb().onReplyAudio?.(0);
    f.cb().onTtsStart();
    f.cb().onTtsEnd(false);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]!.type).toBe('audio.call_log');
    expect(f.sent[0]!.entries!.map((e) => e.step)).toEqual([
      'speak_received',
      'open',
      'first_audio',
      'playback_start',
      'playback_end',
      'closed',
    ]);
    expect(f.sent[0]!.entries!.at(-1)).toMatchObject({ detail: 'spoken', callId: 'call-9' });
    expect(f.end).toHaveBeenCalledTimes(1);
  });

  it('a host error closes it with the reason, and the log still goes out', async () => {
    const f = fakeOpener();
    __setSpeakOpenerForTests(f.opener);
    await speakInterrupt('call-9', 'c1', 'hello');
    f.cb().onError('no voice on the host');
    expect(f.sent[0]!.entries!.at(-1)).toMatchObject({
      step: 'closed',
      detail: 'error: no voice on the host',
    });
  });

  it('a host that closes the socket under it is on the console, not the wire', async () => {
    const f = fakeOpener();
    __setSpeakOpenerForTests(f.opener);
    await speakInterrupt('call-9', 'c1', 'hello');
    f.cb().onClose('no host bridge');
    expect(f.sent).toEqual([]);
    const lines = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(String(lines.at(-1)?.[2])).toContain('closed(closed by the host: no host bridge)');
  });

  it('a second alert supersedes the first, which says so', async () => {
    const f1 = fakeOpener();
    __setSpeakOpenerForTests(f1.opener);
    await speakInterrupt('a', 'c1', 'one');
    const f2 = fakeOpener();
    __setSpeakOpenerForTests(f2.opener);
    await speakInterrupt('b', 'c1', 'two');
    expect(f1.sent[0]!.entries!.at(-1)).toMatchObject({ detail: 'superseded', callId: 'a' });
    expect(f1.end).toHaveBeenCalled();
  });
});
