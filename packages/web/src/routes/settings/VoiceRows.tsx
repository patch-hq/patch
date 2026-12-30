// The Voice rows no generic row can draw: the voice of the chosen speech engine
// and what voice has used.

import {
  usePresenceStore,
  usePreference,
  saveSettings,
  sliderText,
  useTtsVoices,
  useSilentAlertsLine,
  useVoiceChoices,
  useVoiceEngine,
  voiceLine,
} from '@patch/client';
import { playCallSound } from '../../lib/callSound.js';
import { SoundSlider } from './VoiceAgentGroup.js';
import type { JSX } from 'react';
import {
  TTS_BACKEND_LABEL,
  CALL_SOUND_VOLUME_SLIDER as SLIDER,
  TTS_VOICE_SETTING,
  TtsBackendId,
  count,
} from '@patch/wire';
import { ttsVoiceChoices } from '@patch/wire/audio';
import { openVoicePicker } from '../../stores/voicePickerStore.js';
import { Row } from './ui.js';
import { Select } from '../../components/Select.js';

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-GB');
const calls = (n: number): string => `${count(n, 'call')}`;

/** The voice for the chosen speech engine, from that engine's own list. */
function TtsVoiceRowFor({ engine }: { engine: TtsBackendId }): JSX.Element {
  const setting = TTS_VOICE_SETTING[engine];
  const current = usePreference((p) => p[setting]);
  const list = useTtsVoices(engine);
  const voices = list !== undefined && 'voices' in list ? list.voices : undefined;
  const label = TTS_BACKEND_LABEL[engine];
  // Until one is chosen the engine speaks in its default: the first voice its provider lists.
  const choices = ttsVoiceChoices((voices ?? []).map((v) => ({ id: v.id, label: v.name })));
  const shown = current ?? choices[0]?.id;
  return (
    <Row
      title="Voice"
      sub={
        list === undefined
          ? engine === 'kokoro'
            ? 'No host is online to list voices'
            : `Add ${label} key in Settings → Connected services to list voices`
          : 'error' in list
            ? `Could not list ${label} voices: ${list.error}`
            : undefined
      }
      testid="tts-voice-row"
    >
      <Select
        aria-label="Voice"
        data-testid="tts-voice"
        value={shown ?? ''}
        disabled={voices === undefined}
        onChange={(e) => void saveSettings('voice', { [setting]: e.target.value })}
      >
        {shown === undefined ? <option value="">—</option> : null}
        {shown !== undefined && voices !== undefined && !choices.some((v) => v.id === shown) ? (
          <option value={shown}>{`${shown} (not offered)`}</option>
        ) : null}
        {choices.map((v) => (
          <option key={v.id} value={v.id}>
            {v.label}
          </option>
        ))}
      </Select>
    </Row>
  );
}

/** Which hosts cannot speak their own chats' alerts, when some cannot. */
function SilentAlertsRow(): JSX.Element | null {
  const silent = useSilentAlertsLine();
  return silent === null ? null : <Row title="Alerts" sub={silent} testid="tts-silent-hosts" />;
}

/** The voice for the chosen speech engine, with a note when Kokoro is too slow to be usable. */
export function TtsVoiceRow(): JSX.Element | null {
  const ttsBackend = usePreference((p) => p.ttsBackend) ?? 'kokoro';
  const hosts = usePresenceStore((s) => s.hosts);
  const slowKokoro = Object.values(hosts).flatMap((h) =>
    h.host && (h.host.kokoroFirstChunkMs ?? 0) > 5000 ? [h.host] : [],
  );
  return (
    <>
      <SilentAlertsRow />
      {ttsBackend === 'kokoro' && slowKokoro.length > 0 ? (
        <Row
          title="Kokoro is slow"
          sub={`${slowKokoro.map((h) => h.hostName).join(', ')}: first audio takes ${Math.round(Math.max(...slowKokoro.map((h) => h.kokoroFirstChunkMs ?? 0)) / 1000)}s on CPU. Local calls will lag; use another engine.`}
        />
      ) : null}
      {TtsBackendId.isKnown(ttsBackend) ? <TtsVoiceRowFor engine={ttsBackend} /> : null}
    </>
  );
}

/** The account's voice for Read aloud, alerts and calls, with what it still needs and a way to change it. */
export function ReadAloudVoiceRow(): JSX.Element | null {
  const engine = useVoiceEngine();
  const choice = useVoiceChoices().find((c) => c.engine === engine);
  return (
    <>
      <Row title="Voice" sub={choice && voiceLine(choice)} testid="read-aloud-voice-row">
        <button
          type="button"
          className="btn"
          data-testid="read-aloud-voice-change"
          onClick={openVoicePicker}
        >
          Change
        </button>
      </Row>
      <SilentAlertsRow />
    </>
  );
}

type Usage = NonNullable<
  ReturnType<typeof usePresenceStore.getState>['hosts'][string]['host']
>['voiceUsage'];

/**
 * What voice has used across every host, in the providers' own units: tokens
 * for Gemini and OpenAI, credits for ElevenLabs, and the ElevenLabs plan's
 * credits used this period.
 */
function UsageRowsFor({ usages }: { usages: NonNullable<Usage>[] }): JSX.Element {
  const sum = (f: (u: NonNullable<Usage>) => number | undefined): number =>
    usages.reduce((n, u) => n + (f(u) ?? 0), 0);
  const plan = usages.find((u) => u.elevenLabsPlan !== undefined)?.elevenLabsPlan;
  const line = (callsN: number, tokens: number, credits: number, subscription: number): string =>
    [
      calls(callsN),
      `${fmtInt(tokens)} tokens`,
      `${fmtInt(credits)} ElevenLabs credits`,
      ...(subscription > 0 ? [`${fmtInt(subscription)} Claude subscription tokens`] : []),
    ].join(' · ');
  return (
    <>
      <Row title="This month" testid="voice-usage-month">
        <span className="set-sub">
          {line(
            sum((u) => u.monthCalls),
            sum((u) => u.monthTokens),
            sum((u) => u.monthCredits),
            sum((u) => u.monthSubscriptionTokens),
          )}
        </span>
      </Row>
      <Row title="In all" testid="voice-usage-all">
        <span className="set-sub">
          {line(
            sum((u) => u.allCalls),
            sum((u) => u.allTokens),
            sum((u) => u.allCredits),
            sum((u) => u.allSubscriptionTokens),
          )}
        </span>
      </Row>
      {plan ? (
        <Row title="ElevenLabs plan" testid="voice-usage-plan">
          <span className="set-sub">{`${fmtInt(plan.used)} of ${fmtInt(plan.limit)} credits used`}</span>
        </Row>
      ) : null}
    </>
  );
}

export function VoiceUsageRows(): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const usages = Object.values(hosts).flatMap((h) =>
    h.host?.voiceUsage ? [h.host.voiceUsage] : [],
  );
  return usages.length > 0 ? (
    <UsageRowsFor usages={usages} />
  ) : (
    <Row title="No voice usage reported yet" testid="voice-usage-none" />
  );
}

/** How loud a call's sounds play; letting go of the slider plays a sample at the new level. */
export function CallSoundVolumeRow(): JSX.Element {
  const volume = usePreference((p) => p.callSoundVolume);
  return (
    <Row
      title={SLIDER.label}
      sub="Connecting, agent thinking, agent working and the rest. Release the slider to hear it."
      testid="call-sound-volume-row"
    >
      <SoundSlider
        label={SLIDER.label}
        value={volume}
        min={SLIDER.min}
        max={SLIDER.max}
        step={SLIDER.step}
        format={(n) => sliderText(SLIDER, n)}
        testid="call-sound-volume"
        onCommit={(next) =>
          void saveSettings('call sound volume', { callSoundVolume: next }).then((saved) => {
            if (saved) playCallSound('connected');
          })
        }
      />
    </Row>
  );
}
