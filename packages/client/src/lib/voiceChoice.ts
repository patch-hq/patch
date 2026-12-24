// Choosing the account's voice (spec/07 § Read aloud): every engine, its voices and what it still
// needs, as one list the picker on each surface draws, and the one way a choice is saved.

import {
  TTS_BACKEND_LABEL,
  TTS_BACKEND_PROVIDER,
  TTS_VOICE_SETTING,
  TtsBackendId,
  providerKeyInfo,
  type ProviderKeyId,
  type WireEvent,
} from '@patch/wire';
import { hostCanSpeak, ttsVoiceChoices, type VoiceKeys } from '@patch/wire/audio';
import { api } from '../rest/index.js';
import type { AccountPreferences } from '../rest/endpoints/settings.js';
import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';
import { usePreference, usePreferencesStore } from '../stores/preferencesStore.js';
import { saveSettings } from '../stores/settingsWrite.js';
import { useAccountKeys } from './accountKeys.js';

const KOKORO = 'kokoro';

type HostReport = NonNullable<HostPresence['host']>;

/** What each online host last said about itself. */
function onlineReports(hosts: Record<string, HostPresence>): HostReport[] {
  return Object.values(hosts).flatMap((h) => (h.online && h.host ? [h.host] : []));
}

const names = (at: HostReport[]): string => at.map((h) => h.hostName).join(' and ');

/** A computer Kokoro can be downloaded to. */
export interface DownloadTarget {
  hostId: string;
  name: string;
  bytes: number;
}

export type VoiceNeeds =
  | { kind: 'nothing' }
  | { kind: 'key'; id: ProviderKeyId; label: string }
  /** `targets` is empty when no computer that could take it is online. */
  | { kind: 'download'; targets: DownloadTarget[] };

export interface VoiceChoice {
  engine: TtsBackendId;
  title: string;
  /** What it is, where it runs and what it costs. `target` is where a download would go. */
  hint(target?: DownloadTarget): string;
  voices: { id: string; label: string }[];
  /** The voice it speaks in now; undefined until its voices can be listed. */
  voice: string | undefined;
  needs: VoiceNeeds;
}

/** What the picker's button does with a choice. */
export const VOICE_ACTION: Record<VoiceNeeds['kind'], string> = {
  nothing: 'Use this voice',
  key: 'Save key',
  download: 'Download',
};

/** The engine the account speaks with now; Kokoro until one is chosen, or when a newer build's is. */
export function useVoiceEngine(): TtsBackendId {
  const engine = usePreference((p) => p.ttsBackend);
  return engine !== undefined && TtsBackendId.isKnown(engine) ? engine : KOKORO;
}

/** The voice in use, for a settings row: the engine, its voice and what it still needs. */
export function voiceLine({ title, voices, voice, needs }: VoiceChoice): string {
  const name = voices.find((v) => v.id === voice)?.label ?? voice;
  const missing = { nothing: null, key: 'needs a key', download: 'needs a download' }[needs.kind];
  return [title, name, missing].filter(Boolean).join(' · ');
}

/** Why some spoken alerts are silent: a host speaks its own chats' alerts, so each needs the voice. Null when all can. */
export function useSilentAlertsLine(): string | null {
  const ttsBackend = useVoiceEngine();
  const hosts = usePresenceStore((s) => s.hosts);
  const silent = onlineReports(hosts).filter((h) => !hostCanSpeak({ ...h, ttsBackend }));
  return silent.length === 0
    ? null
    : `Not installed on ${names(silent)}, so alerts from chats there are silent. Install it in Settings → Hosts.`;
}

function sizeLabel(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

function kokoro(online: HostReport[]): Pick<VoiceChoice, 'needs' | 'hint'> {
  const ready = online.filter((h) => h.voiceLocal.kokoro);
  if (ready.length > 0) {
    return {
      needs: { kind: 'nothing' },
      hint: () => `Free and private. Already on ${names(ready)}, so there is nothing to download.`,
    };
  }
  const downloading = online.filter((h) =>
    h.components.some((c) => c.id === KOKORO && c.state === 'downloading'),
  );
  if (downloading.length > 0) {
    return {
      needs: { kind: 'nothing' },
      hint: () => `Free and private. Downloading to ${names(downloading)} now.`,
    };
  }
  const targets = online.flatMap((h) =>
    h.components
      .filter((c) => c.id === KOKORO)
      .map((c) => ({ hostId: h.hostId, name: h.hostName, bytes: c.bytes })),
  );
  return {
    needs: { kind: 'download', targets },
    hint: (target) =>
      target === undefined
        ? 'Free and private. No computer is online to download it to.'
        : `Free and private: ${target.name} makes the speech itself, for every chat, while it is on. Downloads the Kokoro voice model there once (${sizeLabel(target.bytes)}).`,
  };
}

function online(
  engine: Exclude<TtsBackendId, 'kokoro'>,
  keys: VoiceKeys,
): Pick<VoiceChoice, 'needs' | 'hint'> {
  const id = TTS_BACKEND_PROVIDER[engine];
  const { label } = providerKeyInfo(id);
  const set = keys[id] === true;
  return {
    needs: set ? { kind: 'nothing' } : { kind: 'key', id, label: `${label} API key` },
    hint: () =>
      set
        ? `Online. Billed to your ${label} key.`
        : `Online. Needs ${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label} API key.`,
  };
}

/** Every engine this build knows, in its fixed order, with the ones that need a key last. */
export function voiceChoices(
  preferences: AccountPreferences,
  keys: VoiceKeys,
  hosts: Record<string, HostPresence>,
): VoiceChoice[] {
  const all = Object.values(hosts);
  const choices = TtsBackendId.options.map((engine): VoiceChoice => {
    const list = all
      .map((h) => h.host?.ttsVoices?.[engine])
      .find((l) => l !== undefined && 'voices' in l);
    const voices = ttsVoiceChoices(
      (list && 'voices' in list ? list.voices : []).map((v) => ({ id: v.id, label: v.name })),
    );
    return {
      engine,
      title: TTS_BACKEND_LABEL[engine],
      voices,
      voice: preferences[TTS_VOICE_SETTING[engine]] ?? voices[0]?.id,
      ...(engine === KOKORO ? kokoro(onlineReports(hosts)) : online(engine, keys)),
    };
  });
  const locked = (c: VoiceChoice): number => (c.needs.kind === 'key' ? 1 : 0);
  return choices.sort((a, b) => locked(a) - locked(b));
}

export function useVoiceChoices(): VoiceChoice[] {
  const preferences = usePreference((p) => p);
  const keys = useAccountKeys() ?? {};
  const hosts = usePresenceStore((s) => s.hosts);
  return voiceChoices(preferences, keys, hosts);
}

/**
 * Take the picker's next step with a choice: store the key it needs, or save it and turn Read aloud
 * on, starting its download first. True once saved. False when there is more to do: the key is in
 * and its voices can now be chosen, or a step was refused, which has been said. Throws when the key
 * was refused.
 */
export async function saveVoiceChoice(
  choice: VoiceChoice,
  given: { voice: string | undefined; key: string; target: DownloadTarget | undefined },
  sendToHost: (hostId: string, event: WireEvent) => boolean,
): Promise<boolean> {
  if (choice.needs.kind === 'key') {
    usePreferencesStore
      .getState()
      .apply(await api.setProviderKey(choice.needs.id, given.key.trim()));
    return false;
  }
  if (choice.needs.kind === 'download') {
    if (given.target === undefined) throw new Error('No computer to download the voice to');
    const { hostId } = given.target;
    if (!sendToHost(hostId, { type: 'host.component_install', hostId, componentId: KOKORO })) {
      return false;
    }
  }
  return saveSettings('Read aloud', {
    ttsBackend: choice.engine,
    ...(given.voice === undefined ? {} : { [TTS_VOICE_SETTING[choice.engine]]: given.voice }),
    experimentalReadAloud: true,
  });
}
