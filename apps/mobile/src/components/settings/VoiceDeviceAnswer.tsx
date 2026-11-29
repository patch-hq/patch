// Settings → Voice: how a voice device's conversation is answered (spec/16),
// and the speech engine and voice for everything Patch says outside a
// voice-agent call (spec/07 § Speaking with no session open).

import React from 'react';
import { DeviceAnswer } from '@patch/wire/audio';
import { TTS_BACKEND_LABEL, TTS_VOICE_SETTING, TtsBackendId, type TtsVoiceList } from '@patch/wire';
import type { AccountPreferences } from '../../api/rest';
import { usePresenceStore } from '../../stores/presenceStore';
import { OptionPicker } from '../OptionPicker';
import { SettingsSection } from '../SettingsSection';
import { patchShared } from './sharedWrite';
import { Chips, Row, WithSettings } from './ui';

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
  const options = (voices ?? []).map((v) => ({
    id: v.id,
    label:
      v.category === 'generated'
        ? `${v.name} (designed)`
        : v.category && v.category !== 'premade'
          ? `${v.name} (${v.category})`
          : v.name,
  }));
  const label = TTS_BACKEND_LABEL[engine];
  return (
    <Row
      title="Voice"
      testID="tts-voice-row"
      subtitle={
        list === undefined
          ? engine === 'kokoro'
            ? 'No host is online to list voices'
            : `Add ${label} key under Hosts → Keys to list voices`
          : 'error' in list
            ? `Could not list ${label} voices: ${list.error}`
            : current === undefined && engine === 'kokoro'
              ? 'Each host’s Kokoro default'
              : undefined
      }
      right={
        <OptionPicker
          testID="tts-voice"
          selectedId={current ?? ''}
          selectedLabel={
            current === undefined ? '—' : (options.find((o) => o.id === current)?.label ?? current)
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

/**
 * The speech engine and voice for spoken alerts, read-aloud, house speakers and
 * the replies a direct call reads out.
 */
export function SpokenSpeechSection(): React.ReactElement {
  return (
    <SettingsSection title="Spoken alerts and replies" testID="settings-spoken-speech">
      <WithSettings testID="spoken-speech">
        {({ preferences }) => {
          const engine = preferences.ttsBackend ?? 'kokoro';
          return (
            <>
              <Row
                title="Speak with"
                subtitle="Alerts, read-aloud and replies read out on a host."
                testID="voice-local-tts"
                stack
              >
                <Chips
                  options={TtsBackendId.options}
                  selected={engine}
                  labelOf={(t) => TTS_BACKEND_LABEL[t]}
                  testIDPrefix="tts-backend"
                  labelPrefix="Speech engine"
                  onSelect={(t) => void patchShared('Speech engine', { ttsBackend: t })}
                />
              </Row>
              <TtsVoiceRow engine={engine} preferences={preferences} />
            </>
          );
        }}
      </WithSettings>
    </SettingsSection>
  );
}

/** How a voice device's conversation is answered (spec/16): by the account's voice agent, or directly. */
export function DeviceAnswerRows({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  const voiceConfig = preferences.voiceConfig;
  return (
    <Row title="Answers with" testID="voice-device-answer-row" stack>
      <Chips
        options={DeviceAnswer.options}
        selected={voiceConfig.deviceAnswer}
        labelOf={(a) => (a === 'agent' ? 'Voice agent' : 'Direct')}
        testIDPrefix="voice-device-answer"
        labelPrefix="Voice devices answer with"
        onSelect={(deviceAnswer) =>
          void patchShared('Voice devices', { voiceConfig: { ...voiceConfig, deviceAnswer } })
        }
      />
    </Row>
  );
}
