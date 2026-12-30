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
import { compactModelLabel, deepinfraModelLabel } from '@patch/wire';
import {
  directCallFluxSettings,
  FLUX_EAGER_EOT_THRESHOLD_MAX,
  FLUX_EAGER_EOT_THRESHOLD_MIN,
} from '@patch/wire/flux';
import { space, typography, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import {
  useChatStore,
  usePreference,
  type AccountPreferences,
  type LinkedDevice,
  useRefreshWhenStale,
  useVoiceCatalog,
} from '@patch/client';
import { saveSettings } from '@patch/client';
import { SoundSlider } from './rows/SoundSlider';
import {
  Chips,
  Disclosure,
  Muted,
  PickerLine,
  SettingsButton,
  ToggleSwitch,
  WithSettings,
} from './ui';
import { Row } from '../ui/Row';
import { catalogText, refreshVoiceCatalog, SoundControls } from './VoiceAgentSection';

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
    void saveSettings('Direct calls', { directCall: changeDirectCall(steps, c) });
  const pickedStt = steps.stt.engine;
  const stt = pickedStt !== undefined && DirectSttChoice.isKnown(pickedStt) ? pickedStt : undefined;
  // A choice made on a newer build that this one does not know is not offered as
  // selected; the setup's problem line says to update the app.
  const picked = steps.tts.engine;
  const tts = picked !== undefined && DirectTtsChoice.isKnown(picked) ? picked : undefined;
  const sttCloud = stt !== undefined && stt !== 'device';
  const ttsCloud = tts !== undefined && tts !== 'device';
  const deepinfra = useVoiceCatalog('deepinfra');
  useRefreshWhenStale('deepinfra', stt === 'deepinfra' || tts === 'deepinfra', refreshVoiceCatalog);
  const modelLabel = (engine: string | undefined) =>
    engine === 'deepinfra'
      ? {
          labelOf: (model: string) =>
            deepinfraModelLabel(deepinfra.state === 'ready' ? deepinfra.entry : undefined, model),
        }
      : {};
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
              {...modelLabel(stt)}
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
              {...modelLabel(tts)}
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
function DirectCallRows({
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

const FLUX_EAGER_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'directCallFluxEagerEotThreshold',
  label: 'Flux eager end-of-turn confidence',
  default: FLUX_EAGER_EOT_THRESHOLD_MIN + 0.2,
  min: FLUX_EAGER_EOT_THRESHOLD_MIN,
  max: FLUX_EAGER_EOT_THRESHOLD_MAX,
  step: 0.05,
};

/** Flux's eager end of turn: Flux says early when you may have finished, and again if you carry on. */
export function FluxEager(): React.ReactElement {
  const eager = usePreference((p) => directCallFluxSettings(p).eagerEotThreshold);
  return (
    <>
      <Row
        title="Flux eager end of turn"
        subtitle="Flux says early when you may have finished, and again if you carry on. Patch only logs it."
        right={
          <ToggleSwitch
            testID="flux-eager-enabled"
            label="Flux eager end of turn"
            value={eager !== undefined}
            onChange={(on) =>
              void saveSettings('Flux eager end of turn', {
                directCallFluxEagerEotThreshold: on ? FLUX_EAGER_SLIDER.default : null,
              })
            }
          />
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
              void saveSettings('Flux eager end of turn', { directCallFluxEagerEotThreshold: n })
            }
          />
        </Row>
      ) : null}
    </>
  );
}

/** The direct call's speech engines, checked against this phone. */
export function DirectCallSetup(): React.ReactElement {
  return (
    <WithSettings testID="direct-call">
      {(data) => <DirectCallRows devices={data.devices} preferences={data.preferences} />}
    </WithSettings>
  );
}
