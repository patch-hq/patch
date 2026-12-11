// Settings → Voice calls → Spoken alerts: the speech engine and voice for
// everything Patch says outside a voice-agent call (spec/07 § Speaking with no
// session open), which is also what a voice device answers with when calls are
// with the chat's agent.

import React from 'react';
import {
  TTS_BACKEND_LABEL,
  TTS_VOICE_SETTING,
  TtsBackendId,
  ttsBackendLabel,
  type TtsVoiceList,
} from '@patch/wire';
import { ttsVoiceChoices } from '@patch/wire/audio';
import type { AccountPreferences } from '../../api/rest';
import { usePresenceStore } from '../../stores/presenceStore';
import { OptionPicker } from '../OptionPicker';
import { ElevenLabsModelRow } from './VoiceAgentSection';
import { patchShared } from './sharedWrite';
import { Chips, Disclosure, WithSettings } from './ui';
import { Row } from '../ui/Row';

/** The voices an engine offers, as the first online host that read them reports (`host.host.ttsVoices`). */
function useTtsVoices(engine: TtsBackendId): TtsVoiceList | undefined {
  const hosts = usePresenceStore((s) => s.hosts);
  return Object.values(hosts)
    .map((h) => h.host?.ttsVoices?.[engine])
    .find((list) => list !== undefined);
}

/** The voice for the chosen engine, from that engine's own list. */
function TtsVoiceRow({
  engine,
  preferences,
}: {
  engine: TtsBackendId;
  preferences: AccountPreferences;
}): React.ReactElement {
  const list = useTtsVoices(engine);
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
        list === undefined
          ? engine === 'kokoro'
            ? 'No host is online to list voices'
            : `Add ${label} key in Settings → Connected services to list voices`
          : 'error' in list
            ? `Could not list ${label} voices: ${list.error}`
            : undefined
      }
      right={
        <OptionPicker
          testID="tts-voice"
          selectedId={shown ?? ''}
          selectedLabel={
            shown === undefined ? '—' : (options.find((o) => o.id === shown)?.label ?? shown)
          }
          options={options}
          disabled={voices === undefined}
          onSelect={(id) => void patchShared('Voice', { [TTS_VOICE_SETTING[engine]]: id })}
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

/**
 * The speech engine and voice for spoken alerts, read-aloud, house speakers and
 * what a voice device answers with when calls are with the chat's agent.
 */
export function SpokenSpeechRows(): React.ReactElement {
  return (
    <WithSettings testID="spoken-speech">
      {({ preferences }) => {
        const engine = preferences.ttsBackend ?? 'kokoro';
        return (
          <Disclosure
            title="Spoken alerts"
            summary={ttsBackendLabel(engine)}
            testID="settings-spoken-speech"
          >
            <Row title="Text to speech" testID="voice-local-tts" stack>
              <Chips
                options={TtsBackendId.options}
                selected={engine}
                labelOf={ttsBackendLabel}
                testIDPrefix="tts-backend"
                labelPrefix="Text to speech"
                onSelect={(t) => void patchShared('Speech engine', { ttsBackend: t })}
              />
            </Row>
            {engine === 'kokoro' ? <KokoroSlowRow /> : null}
            {TtsBackendId.isKnown(engine) ? (
              <TtsVoiceRow engine={engine} preferences={preferences} />
            ) : null}
            {engine === 'elevenlabs' ? (
              <ElevenLabsModelRow preferences={preferences} use="speech" />
            ) : null}
          </Disclosure>
        );
      }}
    </WithSettings>
  );
}
