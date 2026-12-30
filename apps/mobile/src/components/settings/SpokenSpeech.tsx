// Settings → Voice calls → Spoken alerts: the voice for
// everything Patch says outside a voice-agent call (spec/07 § Speaking with no
// session open), which is also what a voice device answers with when calls are
// with the chat's agent.

import {
  useSilentAlertsLine,
  usePresenceStore,
  type AccountPreferences,
  useTtsVoices,
} from '@patch/client';
import React from 'react';
import { TTS_BACKEND_LABEL, TTS_VOICE_SETTING, TtsBackendId } from '@patch/wire';
import { ttsVoiceChoices } from '@patch/wire/audio';
import { OptionPicker } from '../OptionPicker';
import { DeepInfraModelRow, ElevenLabsModelRow } from './VoiceAgentSection';
import { saveSettings } from '@patch/client';
import { WithSettings } from './ui';
import { Row } from '../ui/Row';

/** The voice for the chosen engine, from that engine's own list. */
function TtsVoiceRow({
  engine,
  preferences,
}: {
  engine: TtsBackendId;
  preferences: AccountPreferences;
}): React.ReactElement {
  const list = useTtsVoices(engine);
  const silent = useSilentAlertsLine();
  const current = preferences[TTS_VOICE_SETTING[engine]];
  const voices = list !== undefined && 'voices' in list ? list.voices : undefined;
  // Until one is chosen the engine speaks in its default: the first voice its provider lists.
  const options = ttsVoiceChoices(
    (voices ?? []).map((v) => ({
      id: v.id,
      label:
        v.category === 'generated'
          ? `${v.name} (designed)`
          : v.category && v.category !== 'premade'
            ? `${v.name} (${v.category})`
            : v.name,
    })),
  );
  const shown = current ?? options[0]?.id;
  const label = TTS_BACKEND_LABEL[engine];
  return (
    <Row
      title="Voice"
      testID="tts-voice-row"
      subtitle={
        list !== undefined && 'error' in list
          ? `Could not list ${label} voices: ${list.error}`
          : silent !== null
            ? silent
            : list === undefined
              ? engine === 'kokoro'
                ? 'No host is online to list voices'
                : `Add ${label} key in Settings → Connected services to list voices`
              : undefined
      }
      right={
        <OptionPicker
          testID="tts-voice"
          selectedId={shown ?? ''}
          selectedLabel={
            shown === undefined
              ? '—'
              : (options.find((o) => o.id === shown)?.label ??
                (voices === undefined ? shown : `${shown} (not offered)`))
          }
          options={
            shown !== undefined && voices !== undefined && !options.some((o) => o.id === shown)
              ? [{ id: shown, label: `${shown} (not offered)` }, ...options]
              : options
          }
          disabled={voices === undefined}
          onSelect={(id) => void saveSettings('Voice', { [TTS_VOICE_SETTING[engine]]: id })}
          emptyText="No voices"
        />
      }
    />
  );
}

/** Hosts whose local Kokoro takes over 5s to first audio: calls on it will lag. */
function KokoroSlowRow(): React.ReactElement | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const slow = Object.values(hosts).flatMap((h) =>
    h.host && (h.host.kokoroFirstChunkMs ?? 0) > 5000 ? [h.host] : [],
  );
  if (slow.length === 0) return null;
  const seconds = Math.round(Math.max(...slow.map((h) => h.kokoroFirstChunkMs ?? 0)) / 1000);
  return (
    <Row
      title="Kokoro is slow"
      testID="kokoro-slow-row"
      subtitle={`${slow.map((h) => h.hostName).join(', ')}: first audio takes ${seconds}s on CPU. Local calls will lag; use another engine.`}
    />
  );
}

/** The voice for the engine chosen under Text to speech, with the warning when Kokoro is slow. */
export function TtsVoice(): React.ReactElement {
  return (
    <WithSettings testID="tts-voice-loading">
      {({ preferences }) => {
        const engine = preferences.ttsBackend ?? 'kokoro';
        return (
          <>
            {engine === 'kokoro' ? <KokoroSlowRow /> : null}
            {TtsBackendId.isKnown(engine) ? (
              <TtsVoiceRow engine={engine} preferences={preferences} />
            ) : null}
          </>
        );
      }}
    </WithSettings>
  );
}

export function TtsDeepInfraModel(): React.ReactElement | null {
  return (
    <WithSettings testID="tts-deepinfra-model-loading">
      {({ preferences }) =>
        preferences.ttsBackend === 'deepinfra' ? (
          <DeepInfraModelRow preferences={preferences} />
        ) : null
      }
    </WithSettings>
  );
}

export function TtsElevenLabsModel(): React.ReactElement | null {
  return (
    <WithSettings testID="tts-model-loading">
      {({ preferences }) =>
        (preferences.ttsBackend ?? 'kokoro') === 'elevenlabs' ? (
          <ElevenLabsModelRow preferences={preferences} use="speech" />
        ) : null
      }
    </WithSettings>
  );
}
