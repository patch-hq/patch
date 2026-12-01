// First use of anything that needs setting up (spec/07 § First use).
//
// A feature that is not ready opens one small window: what it is, the real
// choices with what each costs, and one primary action. Starting the work
// closes the window; progress goes to the bell (lib/appTasks.ts); the feature
// is ready when the bell says so. Permissions (the microphone) are asked at the
// moment of first real use, never here.
//
// `openFeatureSetup` is the entry point everything calls: the composer mic, a
// call, read aloud, Getting started's "Set up dictation".

import type { VoiceGap } from '@patch/wire/audio';
import { PROVIDER_KEYS } from '@patch/wire';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { type HostPresence } from '../stores/presenceStore.js';
import { hostLabel } from '../routes/settings/hostScope.js';
import { getDesktopBridge } from './desktopBridge.js';
import { decodeSurfaceClaims } from './credential.js';
import { api } from '../api/rest.js';
import { patchShared } from '../routes/settings/sharedWrite.js';
import { sendToHost } from '../routes/settings/hostWrite.js';
import { downloadLocalDictationModel } from './localDictationModel.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

export type FeatureSetupId = 'dictation' | 'calls' | 'readAloud' | 'voice';

export interface FeatureSetupRequest {
  feature: FeatureSetupId;
  /** The host the feature would run on; else the first online one. */
  hostId?: string;
  /** What the readiness model found missing, for a call or a spoken alert. */
  gap?: VoiceGap;
}

/** One real choice in the window. */
export interface SetupOption {
  id: string;
  title: string;
  hint: string;
  /** Present when the choice needs an API key typed in. */
  key?: { label: string };
  /** The primary button's word for this choice. */
  cta: string;
  /** Disabled with this reason shown as the hint. */
  unavailable?: string;
  start(keyValue: string): Promise<void>;
}

export interface SetupEnv {
  hosts: Record<string, HostPresence>;
  /** Download size of Parakeet on this computer, when the desktop app can run it and it is not yet downloaded. */
  localDownloadBytes: number | null;
}

export function openFeatureSetup(
  feature: FeatureSetupId,
  context: { hostId?: string; gap?: VoiceGap } = {},
): void {
  useFeatureSetupStore.getState().open({ feature, ...context });
}

/** `1_500_000_000` as `1.5 GB`; under a gigabyte, whole megabytes. */
export function sizeLabel(bytes: number): string {
  return bytes >= 1_000_000_000
    ? `${(bytes / 1_000_000_000).toFixed(1).replace(/\.0$/, '')} GB`
    : `${Math.round(bytes / 1_000_000)} MB`;
}

export function titleFor(req: FeatureSetupRequest): string {
  switch (req.feature) {
    case 'dictation':
      return 'Set up dictation';
    case 'readAloud':
      return 'Set up read aloud';
    case 'voice':
      return 'Set up voice';
    case 'calls':
      return req.gap?.need.kind !== undefined &&
        'role' in req.gap.need &&
        req.gap.need.role === 'transcribe'
        ? 'Set up speech recognition'
        : 'Set up voice calls';
  }
}

function pickHost(
  hosts: Record<string, HostPresence>,
  hostId: string | undefined,
): HostPresence | null {
  if (hostId !== undefined && hosts[hostId] !== undefined) return hosts[hostId];
  return Object.values(hosts).find((h) => h.online) ?? null;
}

function componentOption(
  host: HostPresence | null,
  componentId: string,
  title: (name: string) => string,
  hint: (size: string) => string,
  afterInstall?: () => Promise<void>,
): SetupOption {
  const c = host?.host?.components.find((x) => x.id === componentId);
  const name = host ? hostLabel(host) : 'a host';
  return {
    id: componentId,
    title: title(name),
    hint: c ? hint(sizeLabel(c.bytes)) : 'No computer is online to download it to.',
    cta: c?.state === 'installed' ? 'Use' : 'Download',
    ...(host === null || !host.online
      ? { unavailable: `${name} is offline.` }
      : c === undefined
        ? { unavailable: `${name} cannot download it.` }
        : {}),
    async start() {
      if (host === null || c === undefined) throw new Error('No host to install on');
      if (c.state !== 'installed' && c.state !== 'downloading') {
        const sent = sendToHost(host, {
          type: 'host.component_install',
          hostId: host.hostId,
          componentId,
        });
        if (!sent) return;
      }
      await afterInstall?.();
    },
  };
}

async function chooseDictationEngine(
  engine: 'local' | 'whisper' | 'deepgram' | 'elevenlabs' | 'groq',
) {
  const own = decodeSurfaceClaims()?.surfaceId;
  if (own === undefined) throw new Error('This device has no sign-in to save the choice under');
  const current = usePreferencesStore.getState().preferences.deviceDictation ?? {};
  await patchShared('Dictation', { deviceDictation: { ...current, [own]: engine } });
}

function keyOption(
  engine: 'deepgram' | 'elevenlabs' | 'groq',
  title: string,
  keyLabel: string,
  forDictation: boolean,
): SetupOption {
  return {
    id: engine,
    title,
    hint: `Online. Needs ${/^[AEIOU]/.test(keyLabel) ? 'an' : 'a'} ${keyLabel}.`,
    key: { label: keyLabel },
    cta: 'Save',
    async start(value) {
      const v = value.trim();
      if (v === '') throw new Error(`Paste ${/^[AEIOU]/.test(keyLabel) ? 'an' : 'a'} ${keyLabel}`);
      await api.setProviderKey(engine, v);
      if (forDictation) await chooseDictationEngine(engine);
    },
  };
}

/** The real choices for a request, with what each costs. */
export function setupOptions(req: FeatureSetupRequest, env: SetupEnv): SetupOption[] {
  const host = pickHost(env.hosts, req.hostId);
  switch (req.feature) {
    case 'dictation': {
      const options: SetupOption[] = [];
      if (getDesktopBridge()?.localStt) {
        options.push({
          id: 'local',
          title: 'Parakeet on this computer',
          hint:
            env.localDownloadBytes === null
              ? 'Private, works offline.'
              : `Downloads a ${sizeLabel(env.localDownloadBytes)} speech model. Private, works offline.`,
          cta: env.localDownloadBytes === null ? 'Use' : 'Download',
          async start() {
            await chooseDictationEngine('local');
            await downloadLocalDictationModel();
          },
        });
      }
      options.push(
        componentOption(
          host,
          'whisper',
          (n) => `Whisper on ${n}`,
          (size) => `Downloads a ${size} speech model to that host.`,
          () => chooseDictationEngine('whisper'),
        ),
        keyOption('deepgram', 'Deepgram', 'Deepgram API key', true),
        keyOption('elevenlabs', 'ElevenLabs Scribe', 'ElevenLabs API key', true),
        keyOption('groq', 'Groq', 'Groq API key', true),
      );
      return options;
    }
    case 'readAloud':
      return [
        componentOption(
          host,
          'kokoro',
          (n) => `Read aloud on ${n}`,
          (size) => `Downloads a ${size} voice to that host.`,
        ),
      ];
    case 'voice':
      return [
        componentOption(
          host,
          'voice',
          (n) => `Voice on ${n}`,
          (size) => `Downloads ${size} to that host.`,
        ),
      ];
    case 'calls': {
      const need = req.gap?.need;
      if (need?.kind === 'key') {
        const name = PROVIDER_KEYS.find((k) => k.id === need.provider)?.label ?? need.provider;
        const label = `${name} API key`;
        return [
          {
            id: need.provider,
            title: name,
            hint: `Online. Needs ${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label}.`,
            key: { label },
            cta: 'Save',
            async start(value) {
              const v = value.trim();
              if (v === '')
                throw new Error(`Paste ${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label}`);
              await api.setProviderKey(need.provider, v);
            },
          },
        ];
      }
      if (need?.kind === 'engine') {
        const id = need.engine === 'parakeet' ? 'whisper' : need.engine;
        return [
          componentOption(
            host,
            id,
            (n) => (id === 'kokoro' ? `Read aloud on ${n}` : `Whisper on ${n}`),
            (size) => `Downloads ${size} to that host.`,
          ),
        ];
      }
      return [];
    }
  }
}
