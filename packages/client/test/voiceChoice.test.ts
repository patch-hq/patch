import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, TtsBackendId } from '@patch/wire';
import {
  api,
  saveVoiceChoice,
  usePresenceStore,
  usePreferencesStore,
  useSilentAlertsLine,
  useVoiceChoices,
  useVoiceEngine,
  voiceLine,
  voiceChoices,
  type HostPresence,
  type VoiceChoice,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = (
  hostId: string,
  state: string,
  over: { online?: boolean; kokoro?: boolean; host?: null } = {},
): HostPresence =>
  ({
    hostId,
    online: over.online ?? true,
    host:
      over.host === null
        ? null
        : {
            hostId,
            hostName: hostId,
            voiceLocal: { whisper: false, parakeet: false, kokoro: over.kokoro ?? false },
            components: [{ id: 'kokoro', label: 'Kokoro', bytes: 340_000_000, state }],
            ttsVoices: {
              kokoro: {
                voices: [
                  { id: 'v1', name: 'One' },
                  { id: 'v2', name: 'Two' },
                ],
              },
              openai: { error: 'refused' },
            },
          },
  }) as unknown as HostPresence;

const choose = (
  hosts: HostPresence[],
  keys = {},
  preferences: object = {},
): Record<string, VoiceChoice> =>
  Object.fromEntries(
    voiceChoices(
      { ...DEFAULT_SHARED_SETTINGS, ...preferences },
      keys,
      Object.fromEntries(hosts.map((h) => [h.hostId, h])),
    ).map((c) => [c.engine, c]),
  );

afterEach(() => vi.restoreAllMocks());

describe('voiceChoices', () => {
  it('offers every engine, the ones that need a key last', () => {
    const order = voiceChoices(DEFAULT_SHARED_SETTINGS, { gemini: true }, {}).map((c) => c.engine);
    expect([...order].sort()).toEqual([...TtsBackendId.options].sort());
    expect(order.slice(0, 2)).toEqual(['kokoro', 'gemini']);
  });

  it('lists an engine’s voices, in the one chosen or its first', () => {
    const hosts = [host('a', 'not-installed')];
    expect(choose(hosts).kokoro).toMatchObject({
      voice: 'v1',
      voices: [
        { id: 'v1', label: 'One (default)' },
        { id: 'v2', label: 'Two' },
      ],
    });
    expect(choose(hosts, {}, { kokoroVoice: 'v2' }).kokoro!.voice).toBe('v2');
    expect(choose(hosts).openai).toMatchObject({ voices: [], voice: undefined });
  });

  it('a download says what it is, how big, and where it goes', () => {
    const { needs, hint } = choose([
      host('a', 'not-installed'),
      host('b', 'installed', { online: false, kokoro: true }),
      host('c', '', { host: null }),
    ]).kokoro!;
    expect(needs).toEqual({
      kind: 'download',
      targets: [{ hostId: 'a', name: 'a', bytes: 340_000_000 }],
    });
    const target = needs.kind === 'download' ? needs.targets[0] : undefined;
    expect(hint(target)).toContain('Downloads the Kokoro voice model there once (340 MB)');
    expect(hint()).toContain('No computer is online');
  });

  it('needs no download when any online computer has it, or is fetching it', () => {
    const ready = choose([host('a', 'not-installed'), host('b', 'installed', { kokoro: true })]);
    expect(ready.kokoro!.needs.kind).toBe('nothing');
    expect(ready.kokoro!.hint()).toContain('Already on b');
    const fetching = choose([host('a', 'downloading')]).kokoro!;
    expect(fetching.needs.kind).toBe('nothing');
    expect(fetching.hint()).toContain('Downloading to a');
  });

  it('an online engine says whose key pays, or which it needs', () => {
    const c = choose([], { openai: true });
    expect(c.openai!.hint()).toMatch(/^Online\. Billed to your OpenAI/);
    expect(c.elevenlabs!.hint()).toBe('Online. Needs an ElevenLabs API key.');
    expect(c.deepgram!.hint()).toBe('Online. Needs a Deepgram API key.');
    expect(c.deepgram!.needs).toEqual({ kind: 'key', id: 'deepgram', label: 'Deepgram API key' });
  });
});

describe('useVoiceChoices', () => {
  it('follows the account and its hosts', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS, shared: null });
    usePresenceStore.setState({ hosts: { a: host('a', 'installed', { kokoro: true }) } });
    let seen: VoiceChoice[] = [];
    const Probe = (): null => {
      seen = useVoiceChoices();
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe));
    });
    expect(seen[0]).toMatchObject({ engine: 'kokoro', needs: { kind: 'nothing' } });
    act(() => root.unmount());
  });
});

describe('what settings say', () => {
  const read = <T>(hook: () => T): T => {
    let value!: T;
    const Probe = (): null => {
      value = hook();
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe));
    });
    act(() => root.unmount());
    return value;
  };

  it('names the engine in use, Kokoro when none this build knows is chosen', () => {
    const engine = (ttsBackend: unknown): string => {
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_SHARED_SETTINGS, ttsBackend } as never,
      });
      return read(useVoiceEngine);
    };
    expect(engine('openai')).toBe('openai');
    expect(engine(undefined)).toBe('kokoro');
    expect(engine('from-the-future')).toBe('kokoro');
  });

  it('gives the voice and what it needs on one line', () => {
    const c = choose([host('a', 'not-installed')], { openai: true }, { openaiVoice: 'coral' });
    expect(voiceLine(c.kokoro!)).toBe('Kokoro (free) · One (default) · needs a download');
    expect(voiceLine(c.openai!)).toBe('OpenAI · coral');
    expect(voiceLine(c.deepgram!)).toContain('needs a key');
  });

  it('names the online hosts whose alerts are silent', () => {
    const show = (hosts: HostPresence[], ttsBackend = 'kokoro'): string | null => {
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_SHARED_SETTINGS, ttsBackend } as never,
      });
      usePresenceStore.setState({ hosts: Object.fromEntries(hosts.map((h) => [h.hostId, h])) });
      return read(useSilentAlertsLine);
    };
    expect(
      show([
        host('a', 'not-installed'),
        host('b', 'installed', { kokoro: true }),
        host('c', 'not-installed', { online: false }),
        host('d', '', { host: null }),
      ]),
    ).toBe(
      'Not installed on a, so alerts from chats there are silent. Install it in Settings → Hosts.',
    );
    expect(show([host('b', 'installed', { kokoro: true })])).toBeNull();
    expect(show([host('a', 'not-installed')], 'openai')).toBeNull();
  });
});

describe('saveVoiceChoice', () => {
  let save: ReturnType<typeof vi.fn>;
  const send = vi.fn(() => true);
  const given = { voice: 'v2', key: '', target: undefined };

  beforeEach(() => {
    save = vi.fn(async () => undefined);
    send.mockClear().mockReturnValue(true);
    usePreferencesStore.setState({ update: save as never, apply: vi.fn() });
  });

  it('saves the engine, its voice and the feature together', async () => {
    const { kokoro } = choose([host('a', 'installed', { kokoro: true })]);
    expect(await saveVoiceChoice(kokoro!, given, send)).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      ttsBackend: 'kokoro',
      kokoroVoice: 'v2',
      experimentalReadAloud: true,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('starts the download where it was asked to', async () => {
    const { kokoro } = choose([host('a', 'not-installed'), host('b', 'not-installed')]);
    const target = { hostId: 'b', name: 'b', bytes: 1 };
    await saveVoiceChoice(kokoro!, { ...given, target }, send);
    expect(send).toHaveBeenCalledWith('b', {
      type: 'host.component_install',
      hostId: 'b',
      componentId: 'kokoro',
    });
    expect(save).toHaveBeenCalled();
  });

  it('turns nothing on when the download could not be asked for', async () => {
    const { kokoro } = choose([host('a', 'not-installed')]);
    const target = { hostId: 'a', name: 'a', bytes: 1 };
    send.mockReturnValue(false);
    expect(await saveVoiceChoice(kokoro!, { ...given, target }, send)).toBe(false);
    await expect(saveVoiceChoice(kokoro!, given, send)).rejects.toThrow('No computer');
    expect(save).not.toHaveBeenCalled();
  });

  it('stores a key and stays open for the voice; nothing is on until that is chosen', async () => {
    const { deepgram } = choose([]);
    const setKey = vi.spyOn(api, 'setProviderKey').mockResolvedValue({} as never);
    expect(await saveVoiceChoice(deepgram!, { ...given, key: ' k ' }, send)).toBe(false);
    expect(setKey).toHaveBeenCalledWith('deepgram', 'k');
    expect(save).not.toHaveBeenCalled();
    await saveVoiceChoice(
      choose([], { deepgram: true }).deepgram!,
      { ...given, voice: undefined },
      send,
    );
    expect(save).toHaveBeenCalledWith({ ttsBackend: 'deepgram', experimentalReadAloud: true });
    save.mockClear();
    setKey.mockRejectedValue(new Error('too short'));
    await expect(saveVoiceChoice(deepgram!, given, send)).rejects.toThrow('too short');
    expect(save).not.toHaveBeenCalled();
  });
});
