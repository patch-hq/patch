// Settings → Voice calls, when the account calls with the chat's agent (spec/07
// § Direct calls, spec/14 § Voice): one setup for every device — speech to text,
// its model, text to speech, its model, voice, then how it sounds. Each step is
// On device (each device runs its own engine) or a cloud engine the account has
// a key for. Nothing is chosen until the user picks it.

import { type JSX } from 'react';
import {
  DIRECT_TTS_ENGINES,
  changeDirectCall,
  directCallSteps,
  listProviderOf,
  type DirectCallChange,
  type DirectSttEngine,
  type DirectTtsEngine,
  type SpeechEngineReport,
} from '@patch/wire/direct-call';
import type { CatalogProvider } from '@patch/wire/audio';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { patchShared } from './sharedWrite.js';
import { useDevices } from './DevicesPage.js';
import { Disclosure, Group, Note, Pills, Row } from './ui.js';
import { CatalogLine, SoundControls, useVoiceCatalog } from './VoiceAgentGroup.js';

/** A choice from a provider's list. A stored one the list no longer has stays shown. */
function ListSelect({
  label,
  options,
  value,
  labelOf,
  testid,
  onChange,
}: {
  label: string;
  options: string[];
  value: string | undefined;
  labelOf?: (id: string) => string;
  testid: string;
  onChange: (v: string) => void;
}): JSX.Element {
  return (
    <select
      aria-label={label}
      data-testid={testid}
      value={value ?? ''}
      onChange={(e) => {
        if (e.target.value !== '') onChange(e.target.value);
      }}
    >
      {value === undefined ? <option value="">Choose</option> : null}
      {value !== undefined && !options.includes(value) ? (
        <option value={value}>{`${labelOf?.(value) ?? value} (no longer offered)`}</option>
      ) : null}
      {options.map((o) => (
        <option key={o} value={o}>
          {labelOf?.(o) ?? o}
        </option>
      ))}
    </select>
  );
}

/**
 * A cloud engine's model list as the account's hosts read it from the provider:
 * said only when it cannot be shown (loading, failed, no key). An on-device
 * engine has none.
 */
function ListLine({
  step,
  engine,
  testid,
}: {
  step: 'stt' | 'tts';
  engine: DirectSttEngine | DirectTtsEngine;
  testid: string;
}): JSX.Element | null {
  const provider = listProviderOf(step, engine);
  return provider ? <ProviderListLine provider={provider} step={step} testid={testid} /> : null;
}

function ProviderListLine({
  provider,
  step,
  testid,
}: {
  provider: CatalogProvider;
  step: 'stt' | 'tts';
  testid: string;
}): JSX.Element | null {
  const view = useVoiceCatalog(provider);
  if (view.state === 'ready') return null;
  return <CatalogLine view={view} provider={provider} count={0} noun="model" testid={testid} />;
}

function Steps({ report }: { report: SpeechEngineReport }): JSX.Element {
  const setup = usePreferencesStore((s) => s.preferences.directCall);
  const tones = usePreferencesStore((s) => s.preferences.voiceTones);
  const steps = directCallSteps(report, setup, tones);
  const eleven = useVoiceCatalog('elevenlabs');
  const voiceName = (id: string): string =>
    (eleven.state === 'ready' ? eleven.entry.voices?.find((v) => v.id === id)?.label : undefined) ??
    id;
  const id = 'direct';
  const change = (c: DirectCallChange): void =>
    void patchShared('direct calls', { directCall: changeDirectCall(steps, c) });
  const sttEngine = steps.stt.engine;
  const ttsEngine = steps.tts.engine;
  const sttCloud = sttEngine !== undefined && sttEngine !== 'device';
  const ttsCloud = ttsEngine !== undefined && ttsEngine !== 'device';
  const sttDone = sttEngine === 'device' || (sttCloud && steps.sttModel.value !== undefined);
  const sounds =
    sttDone &&
    ttsCloud &&
    steps.voice.value !== undefined &&
    DIRECT_TTS_ENGINES[ttsEngine as DirectTtsEngine].controls.length > 0;
  return (
    <>
      <Group label="Speech to text" testid="settings-direct-stt">
        {steps.problem ? <Note testid={`${id}-problem`}>{steps.problem}</Note> : null}
        <Row title="Hear me with" testid={`${id}-stt-row`} className="stack set-row-choices">
          <Pills
            label="Hear me with"
            options={steps.stt.options.map((o) => o.engine)}
            labels={Object.fromEntries(steps.stt.options.map((o) => [o.engine, o.label]))}
            value={sttEngine}
            testid={`${id}-stt`}
            onChange={(engine) => change({ step: 'stt', engine })}
          />
        </Row>
        {!sttCloud ? null : (
          <Row
            title="Model"
            sub={
              <ListLine
                step="stt"
                engine={sttEngine as DirectSttEngine}
                testid={`${id}-stt-model`}
              />
            }
            testid={`${id}-stt-model-row`}
          >
            <ListSelect
              label="Speech to text model"
              options={steps.sttModel.options}
              value={steps.sttModel.value}
              testid={`${id}-stt-model`}
              onChange={(model) => change({ step: 'sttModel', model })}
            />
          </Row>
        )}
      </Group>
      {!sttDone ? null : (
        <Group label="Text to speech" testid="settings-direct-tts">
          <Row title="Speak with" testid={`${id}-tts-row`} className="stack set-row-choices">
            <Pills
              label="Speak with"
              options={steps.tts.options.map((o) => o.engine)}
              labels={Object.fromEntries(steps.tts.options.map((o) => [o.engine, o.label]))}
              value={ttsEngine}
              testid={`${id}-tts`}
              onChange={(engine) => change({ step: 'tts', engine })}
            />
          </Row>
          {!ttsCloud ? null : (
            <Row
              title="Model"
              sub={
                <ListLine
                  step="tts"
                  engine={ttsEngine as DirectTtsEngine}
                  testid={`${id}-tts-model`}
                />
              }
              testid={`${id}-tts-model-row`}
            >
              <ListSelect
                label="Text to speech model"
                options={steps.ttsModel.options}
                value={steps.ttsModel.value}
                testid={`${id}-tts-model`}
                onChange={(model) => change({ step: 'ttsModel', model })}
              />
            </Row>
          )}
          {!ttsCloud || steps.ttsModel.value === undefined ? null : (
            <Row title="Voice" testid={`${id}-voice-row`}>
              <ListSelect
                label="Voice"
                options={steps.voice.options}
                value={steps.voice.value}
                labelOf={ttsEngine === 'elevenlabs' ? voiceName : undefined}
                testid={`${id}-voice`}
                onChange={(voice) => change({ step: 'voice', voice })}
              />
            </Row>
          )}
          {sounds ? (
            <Disclosure
              title="How it sounds"
              summary={Object.keys(steps.sound).length > 0 ? 'Custom' : 'Default'}
              testid={`${id}-sound`}
            >
              <SoundControls
                engine={DIRECT_TTS_ENGINES[ttsEngine as DirectTtsEngine]}
                stored={steps.sound}
                voice={steps.voice.value as string}
                catalog={undefined}
                disabled={false}
                testid={id}
                onChange={(sound) => change({ step: 'sound', sound })}
              />
            </Disclosure>
          ) : null}
        </Group>
      )}
    </>
  );
}

/**
 * The one setup, checked against the device Settings is open on: its own
 * engines and the account's cloud ones, as it last reported them.
 */
export function DirectCallsGroup(): JSX.Element {
  const { devices } = useDevices();
  const report = devices?.find((d) => d.isCurrent)?.speechEngines;
  if (devices === null) {
    return (
      <Group>
        <Note>Loading…</Note>
      </Group>
    );
  }
  if (!report) {
    return (
      <Group>
        <Note testid="direct-unreported">This device has not reported its speech engines yet.</Note>
      </Group>
    );
  }
  return <Steps report={report} />;
}
