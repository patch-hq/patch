// The live-preview leg of composer dictation. It exists only to paint interim
// words; the clip and the final transcript go over HTTP and owe it nothing. So
// what these pin is the separation: one microphone, frames buffered until the
// socket is up, the session never committed, and a broken preview REPORTED
// rather than passed off as "no partials arrived".

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startDictationPreview, type OpenSession } from '../lib/dictationPreview.js';
import type { AudioSession, AudioSessionCallbacks } from '../lib/audioSession.js';
import { usePresenceStore } from '@patch/client';

function fakeSession(over: Partial<AudioSession> = {}): AudioSession {
  return {
    sessionId: 'sess-1',
    chatId: 'chat1',
    setMuted: () => {},
    finishDictation: () => {},
    isMuted: () => false,
    send: () => true,
    setSessionMode: () => {},
    speak: () => {},
    sendPcm: () => {},
    end: () => {},
    ...over,
  };
}

/** An opener whose resolution the test controls, capturing what it was asked for. */
function deferredOpener(): {
  open: OpenSession;
  opts: () => Parameters<OpenSession>[0];
  resolve: (s: AudioSession) => void;
  reject: (e: Error) => void;
} {
  let seen: Parameters<OpenSession>[0] | null = null;
  let res!: (s: AudioSession) => void;
  let rej!: (e: Error) => void;
  const promise = new Promise<AudioSession>((ok, fail) => {
    res = ok;
    rej = fail;
  });
  const open = ((o: Parameters<OpenSession>[0]) => {
    seen = o;
    return promise;
  }) as OpenSession;
  return { open, opts: () => seen!, resolve: res, reject: rej };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('dictation preview', () => {
  it('opens the session without a microphone of its own', async () => {
    const d = deferredOpener();
    startDictationPreview('chat1', { onPartial: () => {}, onPreviewError: () => {} }, d.open);
    await Promise.resolve();
    expect(d.opts().withMic).toBe(false);
    // Nor an output device: it plays nothing, so it must not wake the speakers.
    expect(d.opts().silent).toBe(true);
    expect(d.opts().chatId).toBe('chat1');
    expect(d.opts().role).toBe('voice-note');
  });

  it('buffers frames captured before the socket is up, then flushes them in order', async () => {
    const d = deferredOpener();
    const sent: number[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: () => {} },
      d.open,
    );
    preview.push(Int16Array.from([1]));
    preview.push(Int16Array.from([2]));
    expect(sent).toEqual([]);
    d.resolve(fakeSession({ sendPcm: (pcm) => sent.push(pcm[0]!) }));
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([1, 2]);
    // And subsequent frames go straight through.
    preview.push(Int16Array.from([3]));
    expect(sent).toEqual([1, 2, 3]);
  });

  it('forwards partials while it is open and stops the moment it is closed', async () => {
    const d = deferredOpener();
    const seen: string[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: (t) => seen.push(t), onPreviewError: () => {} },
      d.open,
    );
    d.resolve(fakeSession());
    await Promise.resolve();
    await Promise.resolve();
    const cbs = d.opts().callbacks as AudioSessionCallbacks;
    cbs.onTranscriptPartial('buy oat');
    cbs.onTranscriptPartial('buy oat milk');
    preview.stop();
    // A partial that arrives after the gesture ended must not repaint a preview
    // the composer has already replaced with the real transcript.
    cbs.onTranscriptPartial('buy oat milk and');
    expect(seen).toEqual(['buy oat', 'buy oat milk']);
  });

  it('never commits the session — closing it must not fire an agent turn', async () => {
    const d = deferredOpener();
    const reasons: (string | undefined)[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: () => {} },
      d.open,
    );
    d.resolve(fakeSession({ end: (reason?: string) => reasons.push(reason) }));
    await Promise.resolve();
    await Promise.resolve();
    preview.stop();
    expect(reasons).toEqual(['cancelled']);
    // Idempotent: a second stop does not re-end it.
    preview.stop();
    expect(reasons).toEqual(['cancelled']);
  });

  it('closes a session that only opened after the gesture already ended', async () => {
    const d = deferredOpener();
    const reasons: (string | undefined)[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: () => {} },
      d.open,
    );
    preview.stop();
    d.resolve(fakeSession({ end: (reason?: string) => reasons.push(reason) }));
    await Promise.resolve();
    await Promise.resolve();
    expect(reasons).toEqual(['cancelled']);
  });

  it('reports a failure to open rather than going quietly dark', async () => {
    const d = deferredOpener();
    const errors: string[] = [];
    startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: (m) => errors.push(m) },
      d.open,
    );
    d.reject(new Error('audio WSS failed to open'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(errors).toEqual(['audio WSS failed to open']);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('reports a session error raised after it opened', async () => {
    const d = deferredOpener();
    const errors: string[] = [];
    startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: (m) => errors.push(m) },
      d.open,
    );
    d.resolve(fakeSession());
    await Promise.resolve();
    await Promise.resolve();
    (d.opts().callbacks as AudioSessionCallbacks).onError('whisper_unavailable: no key');
    expect(errors).toEqual(['whisper_unavailable: no key']);
  });

  describe('finish (streaming engine)', () => {
    it('asks the host to finish once the socket is up and resolves with its final', async () => {
      const d = deferredOpener();
      const finish = vi.fn();
      const preview = startDictationPreview(
        'chat1',
        { onPartial: () => {}, onPreviewError: () => {} },
        d.open,
      );
      const done = preview.finish();
      await Promise.resolve();
      expect(finish).not.toHaveBeenCalled();
      d.resolve(fakeSession({ finishDictation: finish }));
      await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce());
      d.opts().callbacks.onTranscriptFinal('Buy oat milk.', true);
      await expect(done).resolves.toBe('Buy oat milk.');
    });

    it('rejects, and says so, when the stream breaks while finishing', async () => {
      const d = deferredOpener();
      const onPreviewError = vi.fn();
      const preview = startDictationPreview(
        'chat1',
        { onPartial: () => {}, onPreviewError },
        d.open,
      );
      d.resolve(fakeSession());
      await Promise.resolve();
      await Promise.resolve();
      const done = preview.finish();
      d.opts().callbacks.onError('Live dictation failed: Deepgram closed');
      await expect(done).rejects.toThrow('Deepgram closed');
    });

    it('rejects at once when the preview had already failed', async () => {
      const d = deferredOpener();
      const preview = startDictationPreview(
        'chat1',
        { onPartial: () => {}, onPreviewError: () => {} },
        d.open,
      );
      d.reject(new Error('no key'));
      await new Promise((r) => setTimeout(r, 0));
      await expect(preview.finish()).rejects.toThrow('no key');
    });
  });
});

describe('dictation preview — a streaming engine carries on after a drop', () => {
  /** An opener that hands out a new session each time, so a test sees what each was sent. */
  function sessions(over: Partial<AudioSession> = {}) {
    const opened: { opts: Parameters<OpenSession>[0]; sent: number[]; finished: number }[] = [];
    const open = (async (o: Parameters<OpenSession>[0]) => {
      const rec = { opts: o, sent: [] as number[], finished: 0 };
      opened.push(rec);
      return fakeSession({
        sendPcm: (pcm) => void rec.sent.push(...pcm),
        finishDictation: () => void rec.finished++,
        ...over,
      });
    }) as OpenSession;
    return { open, opened };
  }
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('asks to be resumable, and opens a new session that is sent the audio after the settled mark', async () => {
    usePresenceStore.setState({ connection: 'connected' });
    const { open, opened } = sessions();
    const partials: string[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: (t) => partials.push(t), onPreviewError: () => {} },
      open,
      true,
    );
    await settle();
    expect(opened[0]!.opts.resumable).toBe(true);
    for (const v of [1, 2, 3, 4, 5, 6]) preview.push(Int16Array.from([v]));
    opened[0]!.opts.callbacks.onDictationConfirmed!(3, 'one two');
    opened[0]!.opts.callbacks.onClose('gone');
    await settle();
    expect(opened).toHaveLength(2);
    expect(opened[1]!.sent).toEqual([4, 5, 6]);
    opened[1]!.opts.callbacks.onTranscriptPartial('three');
    expect(partials).toEqual(['one two three']);
    const done = preview.finish();
    await settle();
    expect(opened[1]!.finished).toBe(1);
    opened[1]!.opts.callbacks.onTranscriptFinal('three four', true);
    await expect(done).resolves.toBe('one two three four');
  });

  it('with the link down says so, waits, and when finish comes says where to read from', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    const { open, opened } = sessions();
    const errors: string[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: (m) => errors.push(m) },
      open,
      true,
    );
    await settle();
    for (const v of [1, 2, 3, 4]) preview.push(Int16Array.from([v]));
    opened[0]!.opts.callbacks.onDictationConfirmed!(2, 'one');
    opened[0]!.opts.callbacks.onError('socket failed');
    await settle();
    expect(errors).toEqual(['socket failed']);
    expect(opened).toHaveLength(1);
    await expect(preview.finish()).rejects.toThrow();
    expect(preview.tail!()).toEqual({ from: 2, prefix: 'one' });
    preview.stop();
  });

  it('says when the live words are back', async () => {
    usePresenceStore.setState({ connection: 'offline' });
    const { open, opened } = sessions();
    const back = vi.fn();
    const preview = startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: () => {}, onPreviewBack: back },
      open,
      true,
    );
    await settle();
    preview.push(Int16Array.from([1]));
    opened[0]!.opts.callbacks.onClose('gone');
    await settle();
    usePresenceStore.setState({ connection: 'connected' });
    await settle();
    opened[1]!.opts.callbacks.onTranscriptPartial('hi');
    expect(back).toHaveBeenCalledTimes(1);
    preview.stop();
  });

  it('a host that refuses the session is not asked again', async () => {
    usePresenceStore.setState({ connection: 'connected' });
    const { open, opened } = sessions();
    const errors: string[] = [];
    startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: (m) => errors.push(m) },
      open,
      true,
    );
    await settle();
    opened[0]!.opts.callbacks.onHostError({ code: 'voice_key_missing', message: 'no key' });
    await settle();
    expect(opened).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('without resume (a preview beside a recording) a drop only stops the live words', async () => {
    usePresenceStore.setState({ connection: 'connected' });
    const { open, opened } = sessions();
    const errors: string[] = [];
    startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: (m) => errors.push(m) },
      open,
    );
    await settle();
    expect(opened[0]!.opts.resumable).toBeUndefined();
    opened[0]!.opts.callbacks.onClose('gone');
    await settle();
    expect(opened).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('a session the host will not settle words for is not opened again after a drop', async () => {
    usePresenceStore.setState({ connection: 'connected' });
    const { open, opened } = sessions({ resumable: false });
    const errors: string[] = [];
    const preview = startDictationPreview(
      'chat1',
      { onPartial: () => {}, onPreviewError: (m) => errors.push(m) },
      open,
      true,
    );
    await settle();
    preview.push(Int16Array.from([1]));
    opened[0]!.opts.callbacks.onClose('gone');
    await settle();
    expect(opened).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });
});
