// Settings → Voice calls → Call with the chat's agent, on the phone, at parity
// with web (spec/07 § Direct calls, spec/14 § Voice): one setup for every device,
// read like the voice agent's: Speech to text, Agent (the chat's own,
// read-only), Text to speech. Each engine is On device (each device runs its own engine) or a cloud engine the
// account has a key for, and nothing is chosen until the user picks it. The
// steps come from the same wire helpers web uses, and how it sounds is the
// shared engine-description renderer.

import React from 'react';
import { useActiveChatStore } from '../../stores/activeChatStore';
import { Text, View } from 'react-native';
import {
  DIRECT_TTS_ENGINES,
  changeDirectCall,
  directCallSteps,
  listProviderOf,
  type DirectCallChange,
  type DirectSttEngine,
  type DirectTtsEngine,
  type SpeechEngineReport,
  DirectSttChoice,
  DirectTtsChoice,
} from '@patch/wire/direct-call';
import {
  CALL_ROW,
  CHATS_OWN_AGENT,
  type CatalogProvider,
  type SliderControl,
} from '@patch/wire/audio';
import {
  DIRECT_CALL_END_BAND_MAX,
  DIRECT_CALL_END_BAND_MIN,
  DIRECT_CALL_TURN_COMPLETE_MAX,
  DIRECT_CALL_TURN_COMPLETE_MIN,
  DIRECT_CALL_VAD_THRESHOLD_MAX,
  DIRECT_CALL_VAD_THRESHOLD_MIN,
  STT_LOGPROB_THRESHOLD_MAX,
  STT_NO_SPEECH_THRESHOLD_MAX,
  STT_NO_SPEECH_THRESHOLD_MIN,
  compactModelLabel,
} from '@patch/wire';
import {
  DEFAULT_END_BAND,
  DEFAULT_VAD_THRESHOLD,
  DEFAULT_TURN_END_QUIET_MS,
  directCallVadSettings,
  speechTuningIsCustom,
  sttLogprobThreshold,
  sttNoSpeechThreshold,
} from '@patch/wire/silero-vad';
import { directCallTurnComplete, TURN_COMPLETE } from '@patch/wire/smart-turn';
import {
  DEFAULT_FLUX_EOT_THRESHOLD,
  directCallFluxSettings,
  FLUX_EAGER_EOT_THRESHOLD_MAX,
  FLUX_EAGER_EOT_THRESHOLD_MIN,
  FLUX_EOT_THRESHOLD_MAX,
  FLUX_EOT_THRESHOLD_MIN,
  FLUX_EOT_TIMEOUT_MS_MAX,
  FLUX_EOT_TIMEOUT_MS_MIN,
} from '@patch/wire/flux';
import type { AccountPreferences, LinkedDevice } from '../../api/rest';
import { space, typography, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import { useChatStore } from '@patch/client';
import { patchShared } from './sharedWrite';
import { Chips, Disclosure, Muted, PickerLine, SettingsButton, ToggleRow } from './ui';
import { Row } from '../ui/Row';
import {
  catalogText,
  NumberField,
  refreshVoiceCatalog,
  SoundControls,
  SoundSlider,
  useVoiceCatalog,
} from './VoiceAgentSection';

/** A choice from a provider's list. A stored one the list no longer has stays shown. */
function ListPicker({
  options,
  value,
  labelOf = (v) => v,
  testID,
  onSelect,
}: {
  options: string[];
  value: string | undefined;
  labelOf?: (id: string) => string;
  testID: string;
  onSelect: (id: string) => void;
}): React.ReactElement {
  const label =
    value === undefined
      ? 'Choose'
      : options.includes(value)
        ? labelOf(value)
        : `${labelOf(value)} (no longer offered)`;
  return (
    <OptionPicker
      testID={testID}
      selectedId={value ?? ''}
      selectedLabel={label}
      options={options.map((o) => ({ id: o, label: labelOf(o) }))}
      onSelect={onSelect}
      emptyText="Nothing reported"
    />
  );
}

/**
 * A cloud engine's model list as the account's hosts read it from the provider:
 * said only when it cannot be shown (loading, failed, no key). An on-device
 * engine has none.
 */
function ListStatus({
  provider,
  testID,
}: {
  provider: CatalogProvider;
  testID: string;
}): React.ReactElement | null {
  const colors = useTheme();
  const view = useVoiceCatalog(provider);
  if (view.state === 'ready') return null;
  return (
    <Text
      testID={`${testID}-status`}
      style={{ ...typography.meta, color: view.state === 'failed' ? colors.red : colors.ink3 }}
    >
      {catalogText(view, provider, 0, 'model')}
    </Text>
  );
}

function listSubtitle(
  step: 'stt' | 'tts',
  engine: DirectSttEngine | DirectTtsEngine,
  testID: string,
): { subtitle?: React.ReactElement } {
  const provider = listProviderOf(step, engine);
  return provider ? { subtitle: <ListStatus provider={provider} testID={testID} /> } : {};
}

/** Read the cloud engine's list again, on every host holding its key. */
function ListRefresh({
  step,
  engine,
  testID,
}: {
  step: 'stt' | 'tts';
  engine: DirectSttEngine | DirectTtsEngine;
  testID: string;
}): React.ReactElement | null {
  const provider = listProviderOf(step, engine);
  return provider ? <ProviderRefresh provider={provider} testID={testID} /> : null;
}

function ProviderRefresh({
  provider,
  testID,
}: {
  provider: CatalogProvider;
  testID: string;
}): React.ReactElement | null {
  const view = useVoiceCatalog(provider);
  if (view.state === 'no-key') return null;
  return (
    <SettingsButton
      testID={`${testID}-refresh`}
      label="Refresh"
      onPress={() => refreshVoiceCatalog(provider)}
    />
  );
}

/** The Agent row: the chat's own agent. Its model is set per chat, so it is shown for the chat open, if any. */
function AgentRow(): React.ReactElement {
  const colors = useTheme();
  const id = useActiveChatStore((s) => s.activeChatId);
  const model = useChatStore((s) => (id === null ? null : (s.chats[id]?.model ?? null)));
  return (
    <Row title={CALL_ROW.agent} testID="direct-agent-row" stack>
      <Text testID="direct-agent" style={{ ...typography.meta, color: colors.ink3 }}>
        {model === null ? CHATS_OWN_AGENT : `${CHATS_OWN_AGENT} · ${compactModelLabel(model)}`}
      </Text>
    </Row>
  );
}

function Steps({
  report,
  preferences,
}: {
  report: SpeechEngineReport;
  preferences: AccountPreferences;
}): React.ReactElement {
  const steps = directCallSteps(report, preferences.directCall, preferences.voiceTones);
  const id = 'direct';
  const change = (c: DirectCallChange): void =>
    void patchShared('Direct calls', { directCall: changeDirectCall(steps, c) });
  const pickedStt = steps.stt.engine;
  const stt = pickedStt !== undefined && DirectSttChoice.isKnown(pickedStt) ? pickedStt : undefined;
  // A choice made on a newer build that this one does not know is not offered as
  // selected; the setup's problem line says to update the app.
  const picked = steps.tts.engine;
  const tts = picked !== undefined && DirectTtsChoice.isKnown(picked) ? picked : undefined;
  const sttCloud = stt !== undefined && stt !== 'device';
  const ttsCloud = tts !== undefined && tts !== 'device';
  const label = (options: { engine: string; label: string }[]) => (e: string) =>
    options.find((o) => o.engine === e)!.label;
  const sounds =
    ttsCloud &&
    steps.voice.value !== undefined &&
    DIRECT_TTS_ENGINES[tts as DirectTtsEngine].controls.length > 0;
  return (
    <>
      {steps.problem ? (
        <View style={{ paddingHorizontal: space.md + 2, paddingTop: space.sm }}>
          <Muted testID={`${id}-problem`}>{steps.problem}</Muted>
        </View>
      ) : null}
      <Row title={CALL_ROW.speechToText} testID={`${id}-stt-row`} stack>
        <Chips
          options={steps.stt.options.map((o) => o.engine)}
          selected={stt}
          labelOf={label(steps.stt.options)}
          testIDPrefix={`${id}-stt`}
          labelPrefix={CALL_ROW.speechToText}
          onSelect={(engine) => change({ step: 'stt', engine })}
        />
      </Row>
      {!sttCloud ? null : (
        <Row
          title={CALL_ROW.model}
          testID={`${id}-stt-model-row`}
          {...listSubtitle('stt', stt as DirectSttEngine, `${id}-stt-model`)}
          stack
        >
          <PickerLine>
            <ListPicker
              options={steps.sttModel.options}
              value={steps.sttModel.value}
              testID={`${id}-stt-model`}
              onSelect={(model) => change({ step: 'sttModel', model })}
            />
            <ListRefresh step="stt" engine={stt as DirectSttEngine} testID={`${id}-stt-model`} />
          </PickerLine>
        </Row>
      )}
      <AgentRow />
      <Row title={CALL_ROW.textToSpeech} testID={`${id}-tts-row`} stack>
        <Chips
          options={steps.tts.options.map((o) => o.engine)}
          selected={tts}
          labelOf={label(steps.tts.options)}
          testIDPrefix={`${id}-tts`}
          labelPrefix={CALL_ROW.textToSpeech}
          onSelect={(engine) => change({ step: 'tts', engine })}
        />
      </Row>
      {!ttsCloud ? null : (
        <Row
          title={CALL_ROW.model}
          testID={`${id}-tts-model-row`}
          {...listSubtitle('tts', tts as DirectTtsEngine, `${id}-tts-model`)}
          stack
        >
          <PickerLine>
            <ListPicker
              options={steps.ttsModel.options}
              value={steps.ttsModel.value}
              testID={`${id}-tts-model`}
              onSelect={(model) => change({ step: 'ttsModel', model })}
            />
            <ListRefresh step="tts" engine={tts as DirectTtsEngine} testID={`${id}-tts-model`} />
          </PickerLine>
        </Row>
      )}
      {!ttsCloud || steps.ttsModel.value === undefined ? null : (
        <Row title={CALL_ROW.voice} testID={`${id}-voice-row`} stack>
          <ListPicker
            options={steps.voice.options}
            value={steps.voice.value}
            labelOf={(voiceId) => steps.voice.names[voiceId] ?? voiceId}
            testID={`${id}-voice`}
            onSelect={(voice) => change({ step: 'voice', voice })}
          />
        </Row>
      )}
      {sounds ? (
        <Disclosure
          title="How it sounds"
          summary={Object.keys(steps.sound).length > 0 ? 'Custom' : 'Default'}
          testID={`${id}-sound`}
        >
          <SoundControls
            engine={DIRECT_TTS_ENGINES[tts as DirectTtsEngine]}
            stored={steps.sound}
            voice={steps.voice.value as string}
            tones={preferences.voiceTones}
            catalog={undefined}
            disabled={false}
            testID={id}
            onChange={(sound) => change({ step: 'sound', sound })}
          />
        </Disclosure>
      ) : null}
    </>
  );
}

/**
 * The one setup's rows, checked against this phone: its own engines and the
 * account's cloud ones, as it last reported them. A phone that has not
 * reported says so in their place.
 */
export function DirectCallRows({
  devices,
  preferences,
}: {
  devices: LinkedDevice[];
  preferences: AccountPreferences;
}): React.ReactElement {
  const report = devices.find((d) => d.isCurrent)?.speechEngines;
  return report ? (
    <Steps report={report} preferences={preferences} />
  ) : (
    <View style={{ paddingHorizontal: space.md + 2, paddingVertical: space.md }}>
      <Muted testID="direct-unreported">This phone has not reported its speech engines yet.</Muted>
    </View>
  );
}

const VAD_THRESHOLD_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'directCallVadThreshold',
  label: 'Speech threshold',
  default: DEFAULT_VAD_THRESHOLD,
  min: DIRECT_CALL_VAD_THRESHOLD_MIN,
  max: DIRECT_CALL_VAD_THRESHOLD_MAX,
  step: 0.05,
};

const TURN_COMPLETE_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'directCallTurnComplete',
  label: 'Finished threshold',
  default: TURN_COMPLETE,
  min: DIRECT_CALL_TURN_COMPLETE_MIN,
  max: DIRECT_CALL_TURN_COMPLETE_MAX,
  step: 0.01,
};

const END_BAND_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'directCallEndBand',
  label: 'Speech end band',
  default: DEFAULT_END_BAND,
  min: DIRECT_CALL_END_BAND_MIN,
  max: DIRECT_CALL_END_BAND_MAX,
  step: 0.05,
};

const FLUX_EOT_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'directCallFluxEotThreshold',
  label: 'Flux end-of-turn confidence',
  default: DEFAULT_FLUX_EOT_THRESHOLD,
  min: FLUX_EOT_THRESHOLD_MIN,
  max: FLUX_EOT_THRESHOLD_MAX,
  step: 0.05,
};

const FLUX_EAGER_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'directCallFluxEagerEotThreshold',
  label: 'Flux eager end-of-turn confidence',
  default: FLUX_EAGER_EOT_THRESHOLD_MIN + 0.2,
  min: FLUX_EAGER_EOT_THRESHOLD_MIN,
  max: FLUX_EAGER_EOT_THRESHOLD_MAX,
  step: 0.05,
};

/** How Deepgram Flux ends a turn (spec/07 § Direct calls): its own end-of-turn parameters, at Deepgram's defaults. */
export function FluxRows({ preferences }: { preferences: AccountPreferences }): React.ReactElement {
  const flux = directCallFluxSettings(preferences);
  const eager = flux.eagerEotThreshold;
  return (
    <>
      <Row title="Flux end-of-turn confidence" testID="flux-eot-threshold-row" stack>
        <SoundSlider
          control={FLUX_EOT_SLIDER}
          value={flux.eotThreshold}
          disabled={false}
          testID="flux-eot-threshold"
          onCommit={(n) => void patchShared('Flux end of turn', { directCallFluxEotThreshold: n })}
        />
      </Row>
      <ToggleRow
        label="Flux eager end of turn"
        subtitle="Flux says early when you may have finished, and again if you carry on. Patch only logs it."
        value={eager !== undefined}
        testID="flux-eager-enabled"
        onChange={(on) =>
          void patchShared('Flux eager end of turn', {
            directCallFluxEagerEotThreshold: on ? FLUX_EAGER_SLIDER.default : null,
          })
        }
      />
      {eager !== undefined ? (
        <Row title="Eager confidence" testID="flux-eager-threshold-row" stack>
          <SoundSlider
            control={FLUX_EAGER_SLIDER}
            value={eager}
            disabled={false}
            testID="flux-eager-threshold"
            onCommit={(n) =>
              void patchShared('Flux eager end of turn', { directCallFluxEagerEotThreshold: n })
            }
          />
        </Row>
      ) : null}
      <Row
        title="Flux silence limit"
        testID="flux-eot-timeout-row"
        right={
          <NumberField
            value={flux.eotTimeoutMs}
            integer
            min={FLUX_EOT_TIMEOUT_MS_MIN}
            max={FLUX_EOT_TIMEOUT_MS_MAX}
            unit="ms"
            testID="flux-eot-timeout"
            label="Flux silence limit"
            onCommit={(next) =>
              void patchShared('Flux silence limit', { directCallFluxEotTimeoutMs: next })
            }
          />
        }
      />
    </>
  );
}

/**
 * How a direct call tells speech from noise (spec/07 § Direct calls): Silero
 * VAD's speech probability threshold, and the least speech that counts. Absent
 * is Silero's own default.
 */
export function DirectCallSpeechRows({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  // Flux ends turns itself and tells when speech starts: the quiet timer, Smart Turn and the speech-length rows do not apply.
  if (preferences.directCall?.stt.engine === 'deepgram-flux') {
    return <FluxRows preferences={preferences} />;
  }
  const { interruptMinSpeechMs, pauseMs, endBand } = directCallVadSettings(preferences);
  const turnEndQuietMs = preferences.directCallTurnEndQuietMs ?? DEFAULT_TURN_END_QUIET_MS;
  const turnEndQuietEnabled = preferences.directCallTurnEndQuietEnabled !== false;
  return (
    <>
      <Row
        title="Speech needed to interrupt"
        testID="direct-interrupt-row"
        right={
          <NumberField
            value={interruptMinSpeechMs}
            integer
            min={0}
            unit="ms"
            testID="direct-interrupt"
            label="Speech needed to interrupt"
            onCommit={(next) =>
              void patchShared('Speech to interrupt', { directCallInterruptMinSpeechMs: next })
            }
          />
        }
      />
      <Row title="Speech ends below the threshold by" testID="direct-end-band-row" stack>
        <SoundSlider
          control={END_BAND_SLIDER}
          value={endBand}
          disabled={false}
          testID="direct-end-band"
          onCommit={(n) => void patchShared('Speech end band', { directCallEndBand: n })}
        />
      </Row>
      <Row
        title="Pause before checking"
        testID="direct-pause-row"
        right={
          <NumberField
            value={pauseMs}
            integer
            min={0}
            unit="ms"
            testID="direct-pause"
            label="Pause before checking"
            onCommit={(next) =>
              void patchShared('Pause before checking', { directCallPauseMs: next })
            }
          />
        }
      />
      <ToggleRow
        label="Wait before replying"
        subtitle="Quiet after which what you said is sent even if you may not be finished. Off, only Smart Turn decides."
        value={turnEndQuietEnabled}
        testID="direct-turn-end-enabled"
        onChange={(on) =>
          void patchShared('Wait before replying', { directCallTurnEndQuietEnabled: on })
        }
      />
      {turnEndQuietEnabled ? (
        <Row
          title="Wait before replying for"
          testID="direct-turn-end-row"
          right={
            <NumberField
              value={turnEndQuietMs}
              integer
              min={0}
              unit="ms"
              testID="direct-turn-end"
              label="Wait before replying"
              onCommit={(next) =>
                void patchShared('Wait before replying', { directCallTurnEndQuietMs: next })
              }
            />
          }
        />
      ) : null}
    </>
  );
}

/**
 * What counts as speech, for direct calls, hands-free and dictation alike: Silero
 * VAD's threshold, the least speech that counts, Smart Turn's finished threshold
 * and the no-speech confidence (spec/07 § Direct calls).
 */
export function SpeechDetectionRows({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  const { threshold, minSpeechMs } = directCallVadSettings(preferences);
  const turnComplete = directCallTurnComplete(preferences);
  const noSpeech = sttNoSpeechThreshold(preferences);
  const logprob = sttLogprobThreshold(preferences);
  return (
    <>
      <Row title="Speech sensitivity threshold" testID="direct-vad-threshold-row" stack>
        <SoundSlider
          control={VAD_THRESHOLD_SLIDER}
          value={threshold}
          disabled={false}
          testID="direct-vad-threshold"
          onCommit={(n) => void patchShared('Speech threshold', { directCallVadThreshold: n })}
        />
      </Row>
      <Row
        title="Shortest speech that counts"
        testID="direct-vad-min-speech-row"
        right={
          <NumberField
            value={minSpeechMs}
            integer
            min={0}
            unit="ms"
            testID="direct-vad-min-speech"
            label="Shortest speech that counts"
            onCommit={(next) =>
              void patchShared('Shortest speech', { directCallMinSpeechMs: next })
            }
          />
        }
      />
      <Row title="Finished-speaking threshold" testID="direct-turn-complete-row" stack>
        <SoundSlider
          control={TURN_COMPLETE_SLIDER}
          value={turnComplete}
          disabled={false}
          testID="direct-turn-complete"
          onCommit={(n) => void patchShared('Finished threshold', { directCallTurnComplete: n })}
        />
      </Row>
      <Row
        title="No-speech confidence"
        testID="stt-no-speech-row"
        right={
          <NumberField
            value={noSpeech}
            min={STT_NO_SPEECH_THRESHOLD_MIN}
            max={STT_NO_SPEECH_THRESHOLD_MAX}
            testID="stt-no-speech"
            label="No-speech confidence"
            onCommit={(next) =>
              void patchShared('No-speech confidence', { sttNoSpeechThreshold: next })
            }
          />
        }
      />
      <Row
        title="Word confidence"
        testID="stt-logprob-row"
        right={
          <NumberField
            value={logprob}
            max={STT_LOGPROB_THRESHOLD_MAX}
            signed
            testID="stt-logprob"
            label="Word confidence"
            onCommit={(next) => void patchShared('Word confidence', { sttLogprobThreshold: next })}
          />
        }
      />
    </>
  );
}

/** The thresholds and timings behind speech detection, folded away: the defaults suit most people. */
export function FineTuning({
  preferences,
}: {
  preferences: AccountPreferences;
}): React.ReactElement {
  return (
    <Disclosure
      title="Fine tuning"
      summary={speechTuningIsCustom(preferences) ? 'Custom' : 'Default'}
      testID="speech-fine-tuning"
    >
      <SpeechDetectionRows preferences={preferences} />
      {preferences.callMode === 'direct' ? (
        <DirectCallSpeechRows preferences={preferences} />
      ) : null}
    </Disclosure>
  );
}
