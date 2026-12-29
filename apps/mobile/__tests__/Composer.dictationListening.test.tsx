// Composer dictation — keyboard away, listening state visible (spec/07 §
// Dictation into the composer, spec/15 § Composer). Starting a dictation puts
// the soft keyboard away (there is nothing to type while talking); dictation is
// shown INSIDE the input as an italic mic + the words heard so far, which stay
// while the clip is transcribed and give way when the words land. Nothing is
// added above the input, and the input grows to fit the words.
//
// Drives the Composer against a fake dictation session (`dictationFactory`),
// exactly as Composer.voice.test.tsx does.

import React from 'react';
import { useDictationSessionStore } from '../src/lib/dictationSession';
import { landDictatedWords } from '../src/lib/dictationWords';
import { Keyboard, __setWindowDimensions } from 'react-native';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  actAsync,
  byLabel,
  byTestId,
  byType,
  findHost,
  findAllHost,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';
import {
  useChatStore,
  usePresenceStore,
  useComposerDraftStore,
  usePreferencesStore,
} from '@patch/client';
import { LIVE_WORDS_STOPPED } from '@patch/wire';
import { useUiStore } from '../src/stores/uiStore';
import { seedDictation, settingsFixture, putSettings } from './testUtils/settingsFixtures';
import { __clearAllMmkv } from './stubs/mmkv';
import type { DictationHandle, DictationOutcome } from '../src/lib/dictation';
import type * as dictationModule from '../src/lib/dictation';

const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/dictation', async (orig) => ({
  ...(await orig<typeof dictationModule>()),
  transcribeReading: transcribe,
}));

vi.mock('../src/api/rest', () => ({
  api: { skills: vi.fn().mockResolvedValue({ skills: [] }), uploadAttachment: vi.fn() },
}));

import { Composer } from '../src/components/Composer';
import { toastText } from './helpers/errorTitle';

const T0 = new Date('2026-09-24T10:00:00Z').getTime();

function makeFactory(): {
  factory: typeof dictationModule.startDictation;
  finish: ReturnType<typeof vi.fn>;
  partial: (text: string) => void;
} {
  const finish = vi.fn(async (_send: boolean) => ({ kind: 'no-audio' }) as DictationOutcome);
  let onPartial: (text: string) => void = () => undefined;
  const factory = vi.fn((_chat: string, cb: (text: string) => void): DictationHandle => {
    onPartial = cb;
    return { finish };
  }) as unknown as typeof dictationModule.startDictation;
  return { factory, finish, partial: (t) => onPartial(t) };
}

let dismissSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  putSettings(settingsFixture(), { error: null });
  vi.useFakeTimers();
  vi.setSystemTime(T0);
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
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  dismissSpy = vi.spyOn(Keyboard, 'dismiss');
});

afterEach(() => {
  dismissSpy.mockRestore();
  vi.useRealTimers();
});

const mic = (r: ReturnType<typeof renderRN>): Record<string, () => void> =>
  findHost(r.root, byLabel('Dictate into message')).props as Record<string, () => void>;

describe('Composer — the dictation engine follows the account setting', () => {
  const started = (factory: ReturnType<typeof makeFactory>['factory']): unknown =>
    (factory as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[4];

  it('Built-in: the phone dictates on its own recogniser, with tidy-up as set', async () => {
    seedDictation('device', true);
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    expect(started(factory)).toEqual({
      engine: 'phone',
      tidy: true,
      onLiveLost: expect.any(Function),
      onFrame: expect.any(Function),
    });
  });

  it('Deepgram streams; Whisper uploads and has nothing to tidy', async () => {
    seedDictation('deepgram', false);
    const dg = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={dg.factory} />);
    await actAsync(() => mic(r)['onPress']!());
    expect(started(dg.factory)).toEqual({
      engine: 'stream',
      tidy: false,
      onLiveLost: expect.any(Function),
      onFrame: expect.any(Function),
    });
    r.unmount();
    // The first dictation is still running, and a composer back on c1 would take
    // it over; this test wants a fresh one.
    useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);

    seedDictation('whisper', true);
    const w = makeFactory();
    const r2 = renderRN(<Composer chatId="c1" dictationFactory={w.factory} />);
    await actAsync(() => mic(r2)['onPress']!());
    expect(started(w.factory)).toEqual({
      engine: 'whisper',
      tidy: false,
      onLiveLost: expect.any(Function),
      onFrame: expect.any(Function),
    });
  });

  it('a press before settings have loaded waits for them, and says so if they cannot load', async () => {
    const realLoad = usePreferencesStore.getState().load;
    const load = vi.fn(async () => {
      usePreferencesStore.setState({ error: 'offline' });
    });
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    // The mic only shows once settings say experimental features are on, so
    // grab its handler, then lose the settings before pressing.
    const press = mic(r)['onPress']!;
    putSettings(null, { error: null, load });
    await actAsync(() => press());
    expect(load).toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toContain(
      'Couldn’t load settings: offline',
    );

    load.mockImplementationOnce(async () => {
      seedDictation('device');
    });
    putSettings(null, { error: null });
    await actAsync(() => press());
    expect(started(factory)).toEqual({
      engine: 'phone',
      tidy: false,
      onLiveLost: expect.any(Function),
      onFrame: expect.any(Function),
    });
    usePreferencesStore.setState({ load: realLoad });
  });
});

describe('Composer — attaching while dictating', () => {
  it('keeps the + attach button usable mid-dictation, with Cancel beside it', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    expect(queryHost(r.root, byTestId('dictation-cancel'))).toBeNull();
    await actAsync(() => mic(r)['onPress']!());
    expect(findHost(r.root, byTestId('dictation-cancel'))).toBeTruthy();
    const add = findHost(r.root, byTestId('composer-add'));
    expect(add.props.disabled).toBeFalsy();
    await actAsync(() => add.props.onPress());
    expect(findHost(r.root, byTestId('add-menu-image'))).toBeTruthy();
  });
});

describe('Composer — starting a dictation puts the keyboard away', () => {
  it('a tap-started dictation dismisses the keyboard', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    expect(dismissSpy).not.toHaveBeenCalled();
    await actAsync(() => mic(r)['onPress']!());
    expect(dismissSpy).toHaveBeenCalledTimes(1);
  });

  it('a hold-started dictation dismisses the keyboard', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onLongPress']!());
    await actAsync(() => findHost(r.root, byTestId('mic-menu-keep-dictating')).props.onPress());
    expect(dismissSpy).toHaveBeenCalledTimes(1);
  });

  it('the input stays editable — tapping it can bring the keyboard back', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    expect(findHost(r.root, byType('TextInput')).props['editable']).not.toBe(false);
  });
});

describe('Composer — dictation shown inside the input', () => {
  it('is absent at rest', () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    expect(queryHost(r.root, byTestId('dictation-preview'))).toBeNull();
  });

  it('adds no status line above the input; the field mic pulses and the words show in italic', async () => {
    const { factory, partial } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    expect(queryHost(r.root, byTestId('dictation-status'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('dictation-live-words')))).toBe('');
    expect(findHost(r.root, byTestId('mic-listening-ring'))).toBeTruthy();
    await actAsync(() => partial('buy oat'));
    const live = findHost(r.root, byTestId('dictation-live-words'));
    expect(textOf(live)).toBe('buy oat');
    expect((live.props['style'] as { fontStyle: string }).fontStyle).toBe('italic');
  });

  it('caps the dictation box at a compact fraction of the screen, back to the typing cap after', async () => {
    __setWindowDimensions({ height: 800 });
    const { factory, finish, partial } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    const inputMax = (): number =>
      (findHost(r.root, byType('TextInput')).props['style'] as { maxHeight: number }).maxHeight;
    const boxMax = (): number =>
      (
        findHost(r.root, byTestId('dictation-mirror-scroll')).props['style'] as {
          maxHeight: number;
        }
      ).maxHeight;
    expect(inputMax()).toBe(200);
    await actAsync(() => mic(r)['onPress']!());
    await actAsync(() => partial('words'));
    expect(boxMax()).toBe(112);
    __setWindowDimensions({ height: 1200 });
    await actAsync(() => partial('more words'));
    expect(boxMax()).toBe(168);
    finish.mockResolvedValueOnce({ kind: 'text', text: 'words' });
    await actAsync(() => mic(r)['onPress']!());
    expect(inputMax()).toBe(200);
    __setWindowDimensions({ height: 800 });
  });

  it('keeps the words on screen while transcribing, then lands them', async () => {
    const { factory, finish, partial } = makeFactory();
    let resolve!: (o: DictationOutcome) => void;
    finish.mockReturnValueOnce(
      new Promise<DictationOutcome>((res) => {
        resolve = res;
      }),
    );
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    await actAsync(() => partial('buy oat milk'));
    await actAsync(() => {
      mic(r)['onPress']!();
    });
    expect(textOf(findHost(r.root, byTestId('dictation-live-words')))).toBe('buy oat milk');

    await actAsync(() => resolve({ kind: 'text', text: 'buy oat milk' }));
    expect(queryHost(r.root, byTestId('dictation-preview'))).toBeNull();
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('buy oat milk');
    expect(dismissSpy).toHaveBeenCalledTimes(1);
  });

  it('sizes the box from the in-flow mirror, with no measured height state', async () => {
    const { factory, partial } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    await actAsync(() => partial('a long run of words that wraps over several lines'));
    const preview = findHost(r.root, byTestId('dictation-preview'));
    const box = preview.parent!.parent!.props['style'] as { position?: string };
    expect(box.position).toBeUndefined();
    const input = findHost(r.root, byType('TextInput')).props['style'] as { position: string };
    expect(input.position).toBe('absolute');
  });

  it('draws only the mirror while dictating: the input under it is hidden, then shown again', async () => {
    const { factory, finish, partial } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    const inputStyle = () =>
      findHost(r.root, byType('TextInput')).props['style'] as { opacity?: number; color: string };
    await actAsync(() => mic(r)['onPress']!());
    await actAsync(() => partial('and more'));
    expect(inputStyle().opacity).toBe(0);
    finish.mockResolvedValueOnce({ kind: 'text', text: 'and more' });
    await actAsync(() => mic(r)['onPress']!());
    expect(inputStyle().opacity).toBeUndefined();
    expect(inputStyle().color).not.toBe('transparent');
  });

  it('hides nothing while dictating: + and the model switch stay', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    expect(findHost(r.root, byTestId('composer-add'))).toBeTruthy();
    expect(findHost(r.root, byTestId('composer-model-pill'))).toBeTruthy();
    // One line above the input — no status strip and no resize grip (spec/15 § Composer).
    expect(findHost(r.root, byTestId('dictation-line'))).toBeTruthy();
    expect(findAllHost(r.root, byTestId('dictation-grip'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('dictation-mode-status'))).toHaveLength(0);
  });

  it('goes the moment the dictation is cleared', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    await actAsync(() => findHost(r.root, byLabel('Clear dictation')).props['onPress']());
    expect(queryHost(r.root, byTestId('dictation-preview'))).toBeNull();
  });
});

describe('Composer — the waveform follows the mic while dictating', () => {
  it('is absent until dictation starts, then shows the time and the mic as a waveform', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    expect(queryHost(r.root, byTestId('dictation-level'))).toBeNull();
    await actAsync(() => mic(r)['onPress']!());
    expect(findHost(r.root, byTestId('dictation-level'))).toBeTruthy();
    expect(textOf(findHost(r.root, byTestId('dictation-elapsed')))).toBe('0:00');
    expect(findHost(r.root, byTestId('call-wave'))).toBeTruthy();
  });
});

describe('Composer — the connection goes while dictating', () => {
  const drop = () => usePresenceStore.setState({ connection: 'disconnected', hostOnline: false });

  it('the mic stops the recording with no connection, and starts another', async () => {
    const { factory, finish } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    await actAsync(drop);
    await actAsync(() => mic(r)['onPress']!());
    expect(finish).toHaveBeenCalledWith(true);
    const idle = findHost(r.root, byTestId('composer-mic')).props as Record<string, () => void>;
    await actAsync(() => idle['onPress']!());
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('the notice that live words stopped is whole, and a screen reader can reach it', async () => {
    const { factory } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    const options = (factory as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![4] as {
      onLiveLost: (notice: string) => void;
    };
    await actAsync(() => options.onLiveLost(LIVE_WORDS_STOPPED));
    const notice = findHost(r.root, byTestId('dictation-notice'));
    expect(textOf(notice)).toBe(LIVE_WORDS_STOPPED);
    expect(notice.props['numberOfLines']).toBeUndefined();
    const level = findHost(r.root, byTestId('dictation-level'));
    expect(findAllHost(level, byTestId('dictation-notice'))).toHaveLength(0);
  });
});

describe('Composer — a phone with no room', () => {
  it('refuses a dictation under 50 MB free: it is said, and nothing is kept', async () => {
    const { roomToRecord } = await import('../src/lib/recordings');
    vi.mocked(roomToRecord).mockResolvedValueOnce(false);
    const { factory, finish } = makeFactory();
    const r = renderRN(<Composer chatId="c1" dictationFactory={factory} />);
    await actAsync(() => mic(r)['onPress']!());
    expect(finish).toHaveBeenCalledWith(false);
    expect(toastText(useUiStore.getState().errors.at(-1)!)).toContain('No space to record');
    expect(queryHost(r.root, byTestId('dictation-level'))).toBeNull();
  });
});

describe('Composer — caret after dictation', () => {
  beforeEach(() => {
    vi.useRealTimers();
    seedDictation('whisper');
  });

  function factoryFor(outcome: DictationOutcome): typeof dictationModule.startDictation {
    return vi.fn(
      (
        _chat: string,
        _onPartial: unknown,
        _onError: unknown,
        _onPreviewError: unknown,
        options: { onFrame?: (pcm: Int16Array) => void },
      ): DictationHandle => {
        // What the microphone gave: a partial or failed ending is read from it.
        options.onFrame?.(new Int16Array(16_000).fill(3));
        return { finish: vi.fn(async () => outcome) };
      },
    ) as unknown as typeof dictationModule.startDictation;
  }

  const input = (r: ReturnType<typeof renderRN>) => findHost(r.root, byType('TextInput'));

  async function dictate(r: ReturnType<typeof renderRN>): Promise<void> {
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
  }

  it('sits at the end of dictated words in an empty draft', async () => {
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'text', text: 'hello there' })}
      />,
    );
    await dictate(r);
    expect(input(r).props['value']).toBe('hello there');
    expect(input(r).props['selection']).toEqual({ start: 11, end: 11 });
  });

  it('sits at the end after words appended to existing text', async () => {
    useComposerDraftStore.getState().setDraft('c1', 'typed');
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'text', text: 'more' })}
      />,
    );
    await dictate(r);
    expect(input(r).props['value']).toBe('typed more');
    expect(input(r).props['selection']).toEqual({ start: 10, end: 10 });
  });

  it('follows the words read from the device after a partial ending', async () => {
    transcribe.mockResolvedValue('half heard');
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'partial', text: 'half heard', reason: 'died' })}
      />,
    );
    await dictate(r);
    expect(input(r).props['value']).toBe('half heard');
    expect(input(r).props['selection']).toEqual({ start: 10, end: 10 });
  });

  it('follows words delivered through the word sink', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(() => {
      landDictatedWords({ key: 'c1', draft: false }, 'from the pill');
    });
    expect(input(r).props['value']).toBe('from the pill');
    expect(input(r).props['selection']).toEqual({ start: 13, end: 13 });
  });

  it('hands control back once the user types or moves the cursor', async () => {
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'text', text: 'abc' })}
      />,
    );
    await dictate(r);
    await actAsync(() => {
      input(r).props['onSelectionChange']({ nativeEvent: { selection: { start: 1, end: 1 } } });
    });
    expect(input(r).props['selection']).toBeUndefined();
  });
});
