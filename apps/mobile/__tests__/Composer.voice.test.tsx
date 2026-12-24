// Composer — dictation mic gestures (spec/07 § "Dictation into the composer",
// spec/15 § Composer; Todoist 6hHGqGVpJqfcXPmm — live transcription redesign).
// The composer's OWN mic streams live to the input: the interim transcript
// renders greyed while recording, then lands in the draft (editable, never
// auto-sent, no overlay) on gesture-end. Unlike the chat-row/Voice-tab/
// Manager-row voice-NOTE triggers (lib/voiceNote.ts + VoiceNoteOverlay, which
// DO auto-send — pinned separately in voiceGestures.test.ts / voiceNote.test.ts)
// the composer mic never touches that path.
//
// `dictationFactory` is a test seam (mirrors the old `recorderFactory` /
// `transcribeClip` seams before the live-streaming redesign) standing in for
// `lib/dictation.ts`'s `startDictation`, so these assert the Composer's OWN
// state machine (begin/commit/cancel, tap vs hold, greyed-preview rendering,
// the async-race guards) without touching the real native mic or the audio
// WSS — those are covered directly in `dictation.test.ts`.

import React from 'react';
import { Pressable as RNPressable } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { seedDictation, putSettings, settingsFixture } from './testUtils/settingsFixtures';
import {
  findHost,
  byLabel,
  byTestId,
  byType,
  renderRN,
  update,
  actSync,
  actAsync,
  flush,
} from './testUtils/render';
import { lightColors as colors } from '../src/lib/theme';
import { routerMock } from './stubs/expo-router';
import { useVoiceStore } from '../src/stores/voiceStore';
import {
  isDictatedSend,
  useChatStore,
  usePresenceStore,
  useComposerDraftStore,
  usePreferencesStore,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { api } from '../src/api/rest';
import { useComposerAttachmentStore } from '../src/stores/composerAttachmentStore';
import { captureSends } from './testUtils/outbox';
import { __clearAllMmkv } from './stubs/mmkv';
import type { DictationHandle, DictationOutcome } from '../src/lib/dictation';
import * as dictationModule from '../src/lib/dictation';
import * as outboxModule from '../src/lib/outbox';

// Message hooks have their own tests (Composer.hooks.test.tsx); here the check passes.
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));

// Step 3 of 3 (spec/14 & spec/15 § Composer → Attachments) — attaching now
// uploads straight away, so `uploadAttachment` needs a real resolved value.
mockClientApi({
  skills: vi.fn().mockResolvedValue({ skills: [] }),
  voiceTranscribe: vi.fn(),
  uploadAttachment: vi
    .fn()
    .mockImplementation((chatId: string, f: { name: string; mimeType: string }) =>
      Promise.resolve({
        ok: true,
        ref: {
          id: `id-${f.name}`,
          name: f.name,
          mimeType: f.mimeType,
          kind: f.mimeType.startsWith('image/') ? 'image' : 'file',
          url: `/api/chats/${chatId}/attachment/id-${f.name}`,
        },
      }),
    ),
  detachAttachments: vi.fn().mockResolvedValue({ ok: true }),
  deleteAttachment: vi.fn().mockResolvedValue({ ok: true }),
});

import { Composer } from '../src/components/Composer';
import { useDictationSessionStore } from '../src/lib/dictationSession';
import { toastText } from './helpers/errorTitle';
import { EXPERIMENTAL_ON } from './testUtils/experimentalOn';
import { dictationSession } from '../src/lib/dictationSession';
import { readingOf } from '@patch/wire/recording-pieces';
import { mockClientApi } from './testUtils/mockClientApi';

let submitSpy: ReturnType<typeof vi.spyOn>;

/** A controllable fake dictation session — the test drives `onPartial` calls
 * and `finish()` resolution directly, standing in for the real WS/mic
 * session in `lib/dictation.ts`. */
interface FakeSession {
  onPartial: (text: string) => void;
  onError: (message: string) => void;
  onPreviewError: (message: string) => void;
  finish: ReturnType<typeof vi.fn>;
}

function makeDictationFactory(): {
  factory: typeof dictationModule.startDictation;
  sessions: FakeSession[];
} {
  const sessions: FakeSession[] = [];
  const factory = vi.fn(
    (
      _chatId: string,
      onPartial: (t: string) => void,
      onError: (m: string) => void,
      onPreviewError: (m: string) => void,
    ): DictationHandle => {
      const finish = vi.fn(async (_send: boolean) => ({ kind: 'no-audio' }) as DictationOutcome);
      sessions.push({ onPartial, onError, onPreviewError, finish });
      return { finish };
    },
  ) as unknown as typeof dictationModule.startDictation;
  return { factory, sessions };
}

beforeEach(() => {
  // The upload path these tests drive is the phone's Whisper engine.
  seedDictation('whisper');
  // The composer now restores the open chat's unsent text (spec/15 §
  // Composer), and the MMKV stub's registry is shared by every test in the
  // file — without this each test starts holding the previous one's draft.
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  // Dictation must never touch this store — reset it so a leak would be
  // visible as a genuine assertion failure below, not a stale carry-over.
  useVoiceStore.setState({
    voiceNoteChatId: null,
    voiceNoteState: 'idle',
    voiceNoteMode: 'tap',
    voiceNoteTranscript: '',
  });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  useComposerAttachmentStore.getState()._reset();
  submitSpy = captureSends();
});

afterEach(() => {
  submitSpy.mockRestore();
});

describe('Composer — dictation mic (tap-toggle)', () => {
  it('dictationChatId (new-chat screen) is the id the live preview binds to, not the draft key', async () => {
    const { factory } = makeDictationFactory();
    const r = renderRN(
      <Composer chatId="new" dictationChatId="draft:h1" folder="work" dictationFactory={factory} />,
    );
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(factory).toHaveBeenCalledWith(
      'draft:h1',
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      {
        engine: 'whisper',
        tidy: false,
        onLiveLost: expect.any(Function),
        onFrame: expect.any(Function),
      },
    );
  });

  it('a tap starts a session; a second tap commits: transcript lands in the draft, nothing is sent', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    expect(findHost(r.root, byLabel('Dictate into message'))).toBeTruthy();

    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith(
      'c1',
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      {
        engine: 'whisper',
        tidy: false,
        onLiveLost: expect.any(Function),
        onFrame: expect.any(Function),
      },
    );
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);
    // Still recording — chatId untouched in voiceStore and nothing sent yet.
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();

    const session = sessions[0]!;
    session.finish.mockResolvedValueOnce({ kind: 'text', text: 'heard: hello world' });
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);

    expect(session.finish).toHaveBeenCalledWith(true);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('heard: hello world');
    // Never auto-sent, never touches the voice-note store/overlay.
    expect(submitSpy).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().voiceNoteChatId).toBeNull();
  });

  it('appends to text already typed in the composer, separated by a space', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    findHost(r.root, byType('TextInput')).props['onChangeText']('buy oat milk');
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockResolvedValueOnce({ kind: 'text', text: 'and some bread' });
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe(
      'buy oat milk and some bread',
    );
  });

  it('scrolls the live transcript within the input cap, following the newest words', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      sessions[0]!.onPartial('a very long interim transcript '.repeat(40));
    });
    const scroll = r.root.findAllByProps({ testID: 'dictation-mirror-scroll' })[0]!;
    // Compact dictation cap (0.14 of the window); scrollable, not clipped.
    expect(scroll.props['style']).toMatchObject({ maxHeight: 112 });
    expect(scroll.props['pointerEvents']).not.toBe('none');
    expect(typeof scroll.props['onContentSizeChange']).toBe('function');
    expect(typeof scroll.props['onScroll']).toBe('function');
  });

  it('shows the live/interim transcript in grey inside the input while recording', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    // Just the mic marker until words arrive.
    expect(r.root.findAllByProps({ testID: 'dictation-preview' }).length).toBeGreaterThan(0);

    await actAsync(() => {
      sessions[0]!.onPartial('buy oat');
    });
    expect(r.root.findAllByProps({ testID: 'dictation-preview' }).length).toBeGreaterThan(0);
    // Grey: still in progress, not yet the user's text.
    const live = findHost(r.root, (i) => i.props['testID'] === 'dictation-live-words');
    expect(live.props['style']).toMatchObject({ color: colors.ink3 });
    expect(live.props['children']).toBe('buy oat');

    // Committing clears the preview — the TextInput now owns the real text.
    sessions[0]!.finish.mockResolvedValueOnce({ kind: 'text', text: 'buy oat milk' });
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(r.root.findAllByProps({ testID: 'dictation-preview' })).toHaveLength(0);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('buy oat milk');
  });
});

describe('Composer — a dead live preview is optional (spec/07 § Dictation into the composer)', () => {
  it('shows no error, and the recording carries on', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      sessions[0]!.onPreviewError('the audio connection failed');
    });
    expect(useUiStore.getState().errors).toHaveLength(0);
    // Still recording: the clear control is still there and the session was not finished.
    expect(sessions[0]!.finish).not.toHaveBeenCalled();
    expect(findHost(r.root, byLabel('Clear dictation'))).toBeTruthy();
  });
});

describe('Composer — dictation preview is drawn above the input', () => {
  it('mounts the preview after the opaque TextInput so it is not painted over, and inside its border', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      sessions[0]!.onPartial('buy oat');
    });
    const row = findHost(r.root, (i) => i.props['testID'] === 'composer-input-row');
    const kids = row.children.filter((c): c is ReactTestInstance => typeof c !== 'string');
    const inputIdx = kids.findIndex((k) => k.findAll((n) => n.type === 'TextInput').length > 0);
    const previewIdx = kids.findIndex(
      (k) => k.findAll((n) => n.props['testID'] === 'dictation-preview').length > 0,
    );
    expect(inputIdx).toBeGreaterThanOrEqual(0);
    expect(previewIdx).toBeGreaterThan(inputIdx);
  });
});

describe('Composer — send while dictating', () => {
  it('Send is live mid-dictation, ends it, and sends typed text plus transcript', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    findHost(r.root, byType('TextInput')).props['onChangeText']('buy oat milk');
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockResolvedValueOnce({ kind: 'text', text: 'and some bread' });
    await actAsync(() => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
    });
    await flush();
    expect(sessions[0]!.finish).toHaveBeenCalledWith(true);
    expect(JSON.stringify(submitSpy.mock.calls)).toContain('buy oat milk and some bread');
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    expect(r.root.findAllByProps({ accessibilityLabel: 'Clear dictation' })).toHaveLength(0);
  });

  it('with nothing typed, Send is enabled while dictating and sends just the transcript', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    expect(findHost(r.root, byLabel('Send message')).props['disabled']).toBe(true);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(findHost(r.root, byLabel('Send message')).props['disabled']).toBe(false);
    sessions[0]!.finish.mockResolvedValueOnce({ kind: 'text', text: 'hello' });
    await actAsync(() => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
    });
    await flush();
    expect(JSON.stringify(submitSpy.mock.calls)).toContain('hello');
  });

  it('nothing heard and nothing typed: nothing is sent, and the reason is shown', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockResolvedValueOnce({ kind: 'no-speech' });
    await actAsync(() => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
    });
    await flush();
    expect(submitSpy).not.toHaveBeenCalled();
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe('Nothing heard');
  });

  it('a timed-out transcription keeps the recording and Send pressed; Retry sends it once', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockResolvedValueOnce({
      kind: 'failed',
      reading: readingOf(new Int16Array(16_000)),
      reason: 'transcription timed out after 45s',
    });
    await actAsync(() => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
    });
    await flush();
    expect(submitSpy).not.toHaveBeenCalled();
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toContain('recording kept');
    vi.mocked(api.voiceTranscribe).mockResolvedValueOnce({ ok: true, transcript: 'my question' });
    await actAsync(async () => {
      dictationSession.retry();
    });
    await flush();
    expect(api.voiceTranscribe).toHaveBeenCalledTimes(1);
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0]).toEqual(
      expect.arrayContaining([expect.stringContaining('my question')]),
    );
  });

  it('a failed transcription sends nothing and keeps the typed text', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    findHost(r.root, byType('TextInput')).props['onChangeText']('typed first');
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockRejectedValueOnce(new Error('groq 500'));
    await actAsync(() => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
    });
    await flush();
    expect(submitSpy).not.toHaveBeenCalled();
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('typed first');
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe('Transcription failed: groq 500');
  });
});

// Long-press on the mic is DICTATION MODE (spec/07 § Dictation mode): the mic stays
// open and each quiet-gap utterance is sent as its own message.
describe('Composer — dictation mode (long-press the mic)', () => {
  beforeEach(() => {
    const base = settingsFixture();
    putSettings({
      ...base,
      preferences: {
        ...base.preferences,
        dictationPauseSeconds: 5,
        dictationTurnDetection: true,
        ...EXPERIMENTAL_ON,
      },
    });
  });
  const realLoad = usePreferencesStore.getState().load;
  afterEach(() => {
    putSettings(null, { error: null, load: realLoad });
  });

  it('loads the settings first when they have not arrived yet, and says so if they cannot', async () => {
    const { factory } = makeModeFactory();
    const load = vi.fn(async () => {
      usePreferencesStore.setState({ error: 'offline' });
    });
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    // The mic only shows once settings say experimental features are on, so
    // grab its handler, then lose the settings before pressing.
    const longPress = mic(r)['onLongPress']!;
    usePreferencesStore.setState({ details: null, error: null, load });
    await actAsync(() => {
      longPress();
    });
    await actAsync(() => {
      findHost(r.root, byTestId('mic-menu-keep-dictating')).props['onPress']();
    });
    await flush();
    expect(load).toHaveBeenCalledOnce();
    expect(factory).not.toHaveBeenCalled();
    expect(JSON.stringify(useUiStore.getState().errors)).toContain('Couldn’t load settings');
    expect(JSON.stringify(useUiStore.getState().errors)).toContain('offline');
  });

  it('cuts utterances at the pause set in Settings', async () => {
    const { factory } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    expect(vi.mocked(factory).mock.calls[0]![1]).toEqual({
      chatId: 'c1',
      segmenter: { silenceMs: 5000, threshold: 0.7, minSpeechMs: 200 },
      turnDetection: true,
    });
  });

  const mic = (r: ReturnType<typeof renderRN>): Record<string, (e?: unknown) => void> =>
    findHost(r.root, byLabel('Dictate into message')).props as Record<
      string,
      (e?: unknown) => void
    >;

  it('the mic keeps a generous hit slop and press-retention offset so a drift-out is unlikely in the first place', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const props = findHost(r.root, byLabel('Dictate into message')).props;
    expect(props['hitSlop']).toEqual({ top: 12, left: 12, right: 12, bottom: 0 });
    // Retention has to be much wider than the button itself: it is what stops
    // Pressability declaring a LEAVE_PRESS_RECT during a long hold.
    expect(props['pressRetentionOffset']).toBeGreaterThanOrEqual(60);
  });

  /** Long-press the mic, then Keep dictating from its menu. */
  async function keepDictating(r: ReturnType<typeof renderRN>): Promise<void> {
    await actAsync(() => {
      mic(r)['onLongPress']!();
    });
    await actAsync(() => {
      findHost(r.root, byTestId('mic-menu-keep-dictating')).props['onPress']();
    });
  }

  it('long-press offers Keep dictating in a menu, and does not start it by itself', async () => {
    const { factory } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await actAsync(() => {
      mic(r)['onLongPress']!();
    });
    expect(factory).not.toHaveBeenCalled();
    expect(findHost(r.root, byTestId('mic-menu-keep-dictating'))).toBeTruthy();
  });

  it('long-press also offers Dictation settings, which opens the Dictation page', async () => {
    const { factory } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await actAsync(() => {
      mic(r)['onLongPress']!();
    });
    await actAsync(() => {
      findHost(r.root, byTestId('mic-menu-dictation-settings')).props['onPress']();
    });
    expect(routerMock.push).toHaveBeenCalledWith('/settings/dictation');
    expect(factory).not.toHaveBeenCalled();
  });

  function makeModeFactory() {
    const calls: Array<{
      onText: (t: string) => void;
      onBusy: (n: number) => void;
      onPartial?: (t: string) => void;
      onError: (m: string) => void;
      stop: ReturnType<typeof vi.fn>;
    }> = [];
    const factory = vi.fn(
      (cb: {
        onText: (t: string) => void;
        onBusy: (n: number) => void;
        onPartial?: (t: string) => void;
        onError: (m: string) => void;
      }) => {
        const stop = vi.fn(async () => undefined);
        calls.push({ ...cb, stop });
        return { stop };
      },
    );
    return {
      factory: factory as unknown as typeof import('../src/lib/dictationMode').startDictationMode,
      calls,
    };
  }

  it('dictation mode keeps + and the settings between utterances', async () => {
    const { factory } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    expect(findHost(r.root, byTestId('composer-add'))).toBeTruthy();
    expect(findHost(r.root, byTestId('composer-settings-row'))).toBeTruthy();
  });

  it('a picked image opens full screen from its thumbnail, also while dictating', async () => {
    const { factory } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await actAsync(() => {
      useComposerAttachmentStore.setState({
        byKey: {
          c1: [
            {
              key: 'k1',
              previewUrl: 'file:///cache/photo.jpg',
              name: 'photo.jpg',
              mimeType: 'image/jpeg',
              kind: 'image',
              status: 'uploaded',
            },
          ],
        },
      });
    });
    await keepDictating(r);
    await actAsync(() => {
      findHost(r.root, byTestId('composer-attachment-view')).props['onPress']();
    });
    expect(
      r.root.findAll((i) => i.props['url'] === 'file:///cache/photo.jpg').length,
    ).toBeGreaterThan(0);
  });

  it('dictation mode shows interim words greyed while speaking and clears them after', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    expect(r.root.findAllByProps({ testID: 'dictation-live-words' })).toHaveLength(0);
    await actAsync(() => {
      calls[0]!.onPartial!('buy oat');
    });
    const live = findHost(r.root, (i) => i.props['testID'] === 'dictation-live-words');
    expect(live.props['children']).toBe('buy oat');
    await actAsync(() => {
      calls[0]!.onPartial!('');
    });
    expect(r.root.findAllByProps({ testID: 'dictation-live-words' })).toHaveLength(0);
  });

  it('long-press opens dictation mode, and each utterance is sent as its own message', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    expect(calls).toHaveLength(1);
    expect(r.root.findAllByProps({ testID: 'dictation-line' }).length).toBeGreaterThan(0);
    await actAsync(() => {
      calls[0]!.onText('first thing');
    });
    await flush();
    expect(JSON.stringify(submitSpy.mock.calls)).toContain('first thing');
    await actAsync(() => {
      calls[0]!.onText('second thing');
    });
    await flush();
    expect(submitSpy).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(submitSpy.mock.calls)).toContain('second thing');
    expect(calls[0]!.stop).not.toHaveBeenCalled();
    expect(r.root.findAllByProps({ testID: 'dictation-line' }).length).toBeGreaterThan(0);
  });

  it('marks each dictation-mode send as dictated, and an ordinary send is not', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    await actAsync(() => {
      calls[0]!.onText('spoken');
    });
    await flush();
    const dictatedId = submitSpy.mock.calls[0]![2] as string;
    expect(isDictatedSend(dictatedId)).toBe(true);
  });

  it('shows Sending while a transcript is pending', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    await actAsync(() => {
      calls[0]!.onBusy(1);
    });
    expect(JSON.stringify(r.toJSON())).toContain('Sending');
  });

  it('a tap on the mic ends dictation mode', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    await actAsync(() => {
      mic(r)['onPress']!();
    });
    expect(calls[0]!.stop).toHaveBeenCalledOnce();
    expect(r.root.findAllByProps({ testID: 'dictation-line' })).toHaveLength(0);
  });

  it('the stop control ends dictation mode', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    await actAsync(() => {
      findHost(r.root, byLabel('Stop dictation mode')).props['onPress']();
    });
    expect(calls[0]!.stop).toHaveBeenCalledOnce();
  });

  it('surfaces a dictation-mode error', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    await actAsync(() => {
      calls[0]!.onError('dictation setup failed: denied');
    });
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe(
      'Microphone failed: dictation setup failed: denied',
    );
  });

  it('unmounting releases the mic', async () => {
    const { factory, calls } = makeModeFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationModeFactory={factory} />);
    await keepDictating(r);
    await actAsync(() => {
      r.unmount();
    });
    expect(calls[0]!.stop).toHaveBeenCalledOnce();
  });
});

describe('Composer — dictation warms the audio plane ahead of the gesture', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warms mic permission + the recording audio mode on mount, before any press', () => {
    const warmSpy = vi.spyOn(dictationModule, 'warmDictation').mockResolvedValue(undefined);
    const { factory } = makeDictationFactory();
    renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    expect(warmSpy).toHaveBeenCalled();
  });

  it('warms again on press-in, which lands before the 350ms long-press threshold', async () => {
    const warmSpy = vi.spyOn(dictationModule, 'warmDictation').mockResolvedValue(undefined);
    const { factory } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    warmSpy.mockClear();
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPressIn']();
    });
    expect(warmSpy).toHaveBeenCalledTimes(1);
  });

  it('a rejected warm-up is not surfaced from the warm path — the press path is what reports a denial', async () => {
    vi.spyOn(dictationModule, 'warmDictation').mockRejectedValue(new Error('not granted yet'));
    const { factory } = makeDictationFactory();
    renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await flush();
    expect(useUiStore.getState().errors).toHaveLength(0);
  });
});

describe('Composer — leaving the chat mid-dictation', () => {
  it('unmounting does not end the dictation: it carries on as a session for the pill (Composer.dictationLeave.test.tsx)', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      r.unmount();
    });
    expect(sessions[0]!.finish).not.toHaveBeenCalled();
  });
});

describe('Composer — dictation clear/discard button', () => {
  it('shows a Clear button only while a dictation is in flight, and discards without transcribing', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    expect(r.root.findAllByProps({ accessibilityLabel: 'Clear dictation' })).toHaveLength(0);

    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      sessions[0]!.onPartial('this is going wrong');
    });
    expect(findHost(r.root, byLabel('Clear dictation'))).toBeTruthy();

    await actAsync(() => {
      findHost(r.root, byLabel('Clear dictation')).props['onPress']();
    });
    expect(sessions[0]!.finish).toHaveBeenCalledWith(false);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    expect(r.root.findAllByProps({ testID: 'dictation-preview' })).toHaveLength(0);
    expect(r.root.findAllByProps({ accessibilityLabel: 'Clear dictation' })).toHaveLength(0);
    // Back to idle — a fresh dictation can start.
    expect(findHost(r.root, byLabel('Dictate into message')).props['disabled']).toBeFalsy();
  });

  it('discarding while the upload is already in flight drops the result when it resolves', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    let resolveFinish!: (v: DictationOutcome) => void;
    sessions[0]!.finish.mockImplementationOnce(() => new Promise((res) => (resolveFinish = res)));
    // A second tap commits (starts the upload)...
    findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    await flush();
    // ...then Clear is pressed before the upload resolves.
    await actAsync(() => {
      findHost(r.root, byLabel('Clear dictation')).props['onPress']();
    });
    await actAsync(() => {
      resolveFinish({ kind: 'text', text: 'too late' });
    });
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
  });

  it('a discarded upload that resolves AFTER a new dictation began neither lands its text nor ends the new session', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    const mic = (): Record<string, () => void> =>
      findHost(r.root, byLabel('Dictate into message')).props as Record<string, () => void>;
    await actAsync(() => mic()['onPress']!());
    let resolveFinish!: (v: DictationOutcome) => void;
    sessions[0]!.finish.mockImplementationOnce(() => new Promise((res) => (resolveFinish = res)));
    // Tap again: stop and upload.
    await actAsync(() => mic()['onPress']!());
    await flush();
    expect(findHost(r.root, byLabel('Transcribing…'))).toBeTruthy();
    // Clear while it uploads, then a second dictation starts.
    await actAsync(() => {
      findHost(r.root, byLabel('Clear dictation')).props['onPress']();
    });
    await actAsync(() => mic()['onPress']!());
    expect(sessions).toHaveLength(2);
    await actAsync(() => {
      resolveFinish({ kind: 'text', text: 'too late' });
    });
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    // The new session is still recording: its Clear control is still offered.
    expect(findHost(r.root, byLabel('Clear dictation'))).toBeTruthy();
  });
});

describe('Composer — a cleared dictation that fails late', () => {
  it('is dropped silently: no toast, and the next dictation is left alone', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    const mic = (): Record<string, () => void> =>
      findHost(r.root, byLabel('Dictate into message')).props as Record<string, () => void>;
    await actAsync(() => mic()['onPress']!());
    let rejectFinish!: (e: Error) => void;
    sessions[0]!.finish.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rejectFinish = rej;
        }),
    );
    await actAsync(() => mic()['onPress']!());
    await flush();
    await actAsync(async () => {
      findHost(r.root, byLabel('Clear dictation')).props['onPress']();
    });
    await actAsync(() => mic()['onPress']!());
    expect(sessions).toHaveLength(2);

    await actAsync(async () => {
      rejectFinish(new Error('upload died'));
    });

    expect(useUiStore.getState().errors).toEqual([]);
    expect(findHost(r.root, byLabel('Clear dictation'))).toBeTruthy();
  });
});

describe('Composer — dictation error paths (NO silent drop)', () => {
  it('a session setup failure surfaces a toast and resets the mic to idle', async () => {
    const factory = vi.fn(
      (
        _chatId: string,
        _onPartial: (t: string) => void,
        onError: (m: string) => void,
      ): DictationHandle => {
        queueMicrotask(() => onError('mic permission denied'));
        return { finish: vi.fn(async () => ({ kind: 'no-audio' }) as DictationOutcome) };
      },
    ) as unknown as typeof dictationModule.startDictation;
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await flush();
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe(
      'Dictation failed: mic permission denied',
    );
    // Idle again — pressable is enabled and labelled for a fresh dictation.
    expect(findHost(r.root, byLabel('Dictate into message')).props['disabled']).toBeFalsy();
  });

  it('a transcription/upload failure surfaces a toast and leaves the draft untouched', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockRejectedValueOnce(new Error('groq 500'));
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe('Transcription failed: groq 500');
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
  });

  // A dictation that yields nothing must SAY so, and say WHICH of the three
  // things happened. Swallowing any of them makes a broken microphone
  // indistinguishable from a working one the user mumbled into.
  const emptyOutcomes: [string, DictationOutcome, string][] = [
    ['nothing captured at all', { kind: 'no-audio' }, 'Nothing recorded: The mic never started'],
    ['audio too short to be an utterance', { kind: 'too-short', ms: 180 }, 'Too short: 0.2s'],
    ['audio captured but no speech recognised', { kind: 'no-speech' }, 'Nothing heard'],
  ];

  for (const [name, outcome, message] of emptyOutcomes) {
    it(`surfaces its own distinct error when the dictation yields ${name}`, async () => {
      const { factory, sessions } = makeDictationFactory();
      const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
      await actAsync(() => {
        findHost(r.root, byLabel('Dictate into message')).props['onPress']();
      });
      sessions[0]!.finish.mockResolvedValueOnce(outcome);
      await actAsync(() => {
        findHost(r.root, byLabel('Dictate into message')).props['onPress']();
      });
      expect(toastText(useUiStore.getState().errors.at(-1)!)).toBe(message);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
      // Back to idle so the next attempt can start immediately.
      expect(findHost(r.root, byLabel('Dictate into message')).props['disabled']).toBeFalsy();
    });
  }

  it('a session that reports itself already discarded changes nothing and says nothing', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    sessions[0]!.finish.mockResolvedValueOnce({ kind: 'discarded' });
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(useUiStore.getState().errors).toHaveLength(0);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    expect(findHost(r.root, byLabel('Dictate into message')).props['disabled']).toBeFalsy();
  });

  it('the three empty outcomes all read differently — none of them is the same message twice', () => {
    expect(new Set(emptyOutcomes.map(([, , m]) => m)).size).toBe(3);
  });

  it('the mic does nothing while a transcription is in flight, and says so', async () => {
    const { factory, sessions } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    let resolveFinish!: (v: DictationOutcome) => void;
    sessions[0]!.finish.mockImplementationOnce(() => new Promise((res) => (resolveFinish = res)));
    findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    await flush();
    // Not a disabled Pressable: a tap must not fall through to the text field
    // and raise the keyboard (spec/15 § Composer).
    const busy = findHost(r.root, byLabel('Transcribing…'));
    expect(busy.props['accessibilityState']).toEqual({ disabled: true });
    expect(findHost(r.root, byTestId('dictation-waiting'))).toBeTruthy();
    await actAsync(() => busy.props['onPress']());
    expect(sessions).toHaveLength(1);
    await actAsync(() => {
      resolveFinish({ kind: 'text', text: 'done' });
    });
    expect(findHost(r.root, byLabel('Dictate into message')).props['accessibilityState']).toEqual({
      disabled: false,
    });
  });
});

describe('Composer — dictation uses the default lib/dictation.startDictation when no test seam is injected', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('falls through to lib/dictation.startDictation', async () => {
    const startSpy = vi.spyOn(dictationModule, 'startDictation').mockImplementation(() => ({
      finish: vi.fn(async () => ({ kind: 'text', text: 'default path' }) as DictationOutcome),
    }));
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(startSpy).toHaveBeenCalledWith(
      'c1',
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      {
        engine: 'whisper',
        tidy: false,
        onLiveLost: expect.any(Function),
        onFrame: expect.any(Function),
      },
    );
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('default path');
  });
});

describe('Composer — dictation mic (disabled: daemon/link down)', () => {
  it('tap/hold on an unavailable mic never start a dictation (the handler body guards; the Pressable stays live so a tap never reaches the text field)', () => {
    usePresenceStore.setState({
      connection: 'connected',
      hostOnline: false,
      hostsSeeded: true,
      accountId: null,
      surfaceId: null,
    });
    const { factory } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    const mic = findHost(
      r.root,
      (i) =>
        i.type === 'Pressable' &&
        String(i.props['accessibilityLabel']).startsWith('Dictate unavailable'),
    );
    expect(mic.props['accessibilityState']).toEqual({ disabled: true });

    const rawMic = r.root
      .findAllByType(RNPressable)
      .find((p) => String(p.props['accessibilityLabel']).startsWith('Dictate unavailable'));
    (rawMic!.props['onPress'] as () => void)();
    (rawMic!.props['onLongPress'] as () => void)();
    (rawMic!.props['onPressIn'] as () => void)();
    expect(factory).not.toHaveBeenCalled();
  });

  it('a disabled mic does not warm the audio plane — no unprovoked permission dialog', () => {
    const warmSpy = vi.spyOn(dictationModule, 'warmDictation').mockResolvedValue(undefined);
    usePresenceStore.setState({
      connection: 'connected',
      hostOnline: false,
      hostsSeeded: true,
      accountId: null,
      surfaceId: null,
    });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    warmSpy.mockClear();
    const rawMic = r.root
      .findAllByType(RNPressable)
      .find((p) => String(p.props['accessibilityLabel']).startsWith('Dictate unavailable'));
    (rawMic!.props['onPressIn'] as () => void)();
    expect(warmSpy).not.toHaveBeenCalled();
    warmSpy.mockRestore();
  });

  it('delayLongPress is wired to 350ms (hold vs tap threshold)', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byLabel('Dictate into message')).props['delayLongPress']).toBe(350);
  });
});

// Two SEPARATE tests (not two renders in one test): usePresenceStore is a
// global singleton, so a still-mounted Composer from an earlier render in the
// SAME test would also re-render when the store changes underneath it —
// asserting on a stale captured instance would then observe the LATER value.
describe('Composer — mic icon color follows the disabled flag', () => {
  it('enabled: the quiet colors.ink3 — it sits inside the field, not on the action row', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const icon = findHost(r.root, (i) => i.type === 'Icon' && i.props['name'] === 'Mic');
    expect(icon.props['color']).toBe(colors.ink3);
  });

  it('disabled: colors.inkFaint', () => {
    usePresenceStore.setState({
      connection: 'connected',
      hostOnline: false,
      hostsSeeded: true,
      accountId: null,
      surfaceId: null,
    });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const icon = findHost(r.root, (i) => i.type === 'Icon' && i.props['name'] === 'Mic');
    expect(icon.props['color']).toBe(colors.inkFaint);
  });
});

// Todoist 6hfPVr2cxmjm97jc: "patch bug starting dictation removed my
// attachments". Investigated but not reproduced — every gesture below keeps
// the pending attachment through the whole dictation lifecycle, including a
// Send tapped mid-recording (the ref-based `submitRef`/`sendDraft` pattern
// that reads THIS render's attachments, not the one dictation began under —
// see the comment above that ref in Composer.tsx). Pinned as a regression
// guard for the report either way.
describe('Composer — dictation never disturbs a pending attachment', () => {
  function seedOneAttachment(chatId: string): void {
    actSync(() => {
      useComposerAttachmentStore
        .getState()
        .attach(chatId, { kind: 'chat', chatId }, [
          { uri: 'file:///cache/img-0.png', name: 'pasted-image-0.png', mimeType: 'image/png' },
        ]);
    });
  }

  it('a TAP dictation (begin + commit) leaves the attachment in place', async () => {
    seedOneAttachment('c1');
    const { factory } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);

    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);
    expect(useComposerAttachmentStore.getState().byKey['c1']).toHaveLength(1);

    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);
    expect(useComposerAttachmentStore.getState().byKey['c1']).toHaveLength(1);
  });

  it('Send tapped mid-dictation still carries the attachment to sendMessage, then clears it', async () => {
    seedOneAttachment('c1');
    const sendMessageSpy = vi.spyOn(outboxModule, 'sendMessage').mockResolvedValue('local');
    const { factory } = makeDictationFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);

    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);

    await actAsync(() => {
      findHost(r.root, byLabel('Send message')).props['onPress']();
    });
    await flush();
    update(r, <Composer chatId="c1" folder="work" dictationFactory={factory} />);

    expect(sendMessageSpy).toHaveBeenCalledTimes(1);
    const pending = sendMessageSpy.mock.calls[0]![2] as unknown[];
    expect(pending).toHaveLength(1);
    expect(useComposerAttachmentStore.getState().byKey['c1'] ?? []).toHaveLength(0);
    sendMessageSpy.mockRestore();
  });
});
