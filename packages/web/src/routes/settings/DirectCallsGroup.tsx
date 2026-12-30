// Settings → Voice calls → Call, when the account calls with the chat's agent
// (spec/07 § Direct calls, spec/14 § Voice): one setup for every device, read
// the same way as the voice agent's — Speech to text (and its model), Agent (the
// chat's own, read-only), Text to speech (its model, voice, how it sounds). Each
// engine is On device (each device runs its own) or a cloud engine the account
// has a key for. Nothing is chosen until the user picks it.

import { useEffect, useState, type JSX } from 'react';
import { visibleChatIds } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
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
  directCallFluxSettings,
  FLUX_EAGER_EOT_THRESHOLD_MAX,
  FLUX_EAGER_EOT_THRESHOLD_MIN,
} from '@patch/wire/flux';
import { CALL_ROW, CHATS_OWN_AGENT, type CatalogProvider } from '@patch/wire/audio';
import { compactModelLabel, deepinfraModelLabel } from '@patch/wire';
import { useDevices } from './DevicesRows.js';
import {
  saveSettings,
  useChatStore,
  usePreference,
  useRefreshWhenStale,
  useVoiceCatalog,
} from '@patch/client';
import { Disclosure, Note, Pills, Row, SettingsWait } from './ui.js';
import { Toggle } from '../../components/Toggle.js';
import {} from '@patch/wire';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { LOCAL_TTS_TASK, downloadLocalTtsModel } from '../../lib/localTtsModel.js';
import { useAppTasksStore } from '../../stores/appTasksStore.js';
import { CatalogLine, refreshVoiceCatalog, SoundControls } from './VoiceAgentGroup.js';
import { Select } from '../../components/Select.js';

const labelProp = (labelOf: ((id: string) => string) | undefined) => (labelOf ? { labelOf } : {});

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
    <Select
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
    </Select>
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
  return provider ? <ProviderListLine provider={provider} testid={testid} /> : null;
}

function ProviderListLine({
  provider,
  testid,
}: {
  provider: CatalogProvider;
  testid: string;
}): JSX.Element | null {
  const view = useVoiceCatalog(provider);
  if (view.state === 'ready') return null;
  return <CatalogLine view={view} provider={provider} count={0} noun="model" testid={testid} />;
}

/** The Agent row: the chat's own agent. Its model is set per chat, so it is shown for the chat open beside Settings, if any. */
function AgentRow(): JSX.Element {
  const id = useLayoutStore((s) => visibleChatIds(s)[0] ?? null);
  const model = useChatStore((s) => (id === null ? null : (s.chats[id]?.model ?? null)));
  return (
    <Row title={CALL_ROW.agent} testid="direct-agent-row">
      <span className="set-sub" data-testid="direct-agent">
        {model === null ? CHATS_OWN_AGENT : `${CHATS_OWN_AGENT} · ${compactModelLabel(model)}`}
      </span>
    </Row>
  );
}

/**
 * "On device" speech in the desktop app needs Kokoro downloaded. Shown only when
 * it is picked and not installed (or while it downloads); a browser has nothing
 * to download into, and the call's own error says so.
 */
function LocalTtsDownload(): JSX.Element | null {
  const tts = getDesktopBridge()?.localTts;
  const [status, setStatus] = useState<{ installed: boolean; downloadBytes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const task = useAppTasksStore((s) => s.tasks.find((t) => t.id === LOCAL_TTS_TASK));
  const taskGone = task === undefined;
  useEffect(() => {
    if (!tts) return;
    tts.status().then(setStatus, (e: Error) => setError(e.message));
  }, [tts, taskGone]);
  if (!tts) return null;
  const running = task?.state === 'running';
  if (!running && status?.installed !== false && error === null && task?.state !== 'failed') {
    return null;
  }
  const mb = (n: number): string => `${Math.round(n / 1_000_000)} MB`;
  return (
    <Row title="Kokoro" testid="direct-tts-local-row">
      <span className="set-sub-line" data-testid="direct-tts-local-status">
        {error !== null ? <span className="set-sub-error">{error} </span> : null}
        {task?.state === 'failed' ? <span className="set-sub-error">{task.error} </span> : null}
        {running ? (
          `Downloading ${task.figure ?? ''}`.trim()
        ) : status !== null && !status.installed ? (
          <>
            Not downloaded ({mb(status.downloadBytes)}).{' '}
            <button
              type="button"
              className="btn"
              data-testid="direct-tts-local-download"
              onClick={() => {
                setError(null);
                void downloadLocalTtsModel();
              }}
            >
              Download
            </button>
          </>
        ) : null}
      </span>
    </Row>
  );
}

function Steps({ report }: { report: SpeechEngineReport }): JSX.Element {
  const setup = usePreference((p) => p.directCall);
  const tones = usePreference((p) => p.voiceTones);
  const steps = directCallSteps(report, setup, tones);
  const id = 'direct';
  const change = (c: DirectCallChange): void =>
    void saveSettings('direct calls', { directCall: changeDirectCall(steps, c) });
  const pickedStt = steps.stt.engine;
  const sttEngine =
    pickedStt !== undefined && DirectSttChoice.isKnown(pickedStt) ? pickedStt : undefined;
  // A choice made on a newer build that this one does not know is not offered as
  // selected; the setup's problem line says to update the app.
  const picked = steps.tts.engine;
  const ttsEngine = picked !== undefined && DirectTtsChoice.isKnown(picked) ? picked : undefined;
  const sttCloud = sttEngine !== undefined && sttEngine !== 'device';
  const ttsCloud = ttsEngine !== undefined && ttsEngine !== 'device';
  const deepinfra = useVoiceCatalog('deepinfra');
  useRefreshWhenStale(
    'deepinfra',
    sttEngine === 'deepinfra' || ttsEngine === 'deepinfra',
    refreshVoiceCatalog,
  );
  const modelLabel = (engine: string | undefined) =>
    engine === 'deepinfra'
      ? (model: string) =>
          deepinfraModelLabel(deepinfra.state === 'ready' ? deepinfra.entry : undefined, model)
      : undefined;
  const sounds =
    ttsCloud &&
    steps.voice.value !== undefined &&
    DIRECT_TTS_ENGINES[ttsEngine as DirectTtsEngine].controls.length > 0;
  return (
    <>
      {steps.problem ? <Note testid={`${id}-problem`}>{steps.problem}</Note> : null}
      <Row title={CALL_ROW.speechToText} testid={`${id}-stt-row`} className="stack set-row-choices">
        <Pills
          label={CALL_ROW.speechToText}
          options={steps.stt.options.map((o) => o.engine)}
          labels={Object.fromEntries(steps.stt.options.map((o) => [o.engine, o.label]))}
          value={sttEngine}
          testid={`${id}-stt`}
          onChange={(engine) => change({ step: 'stt', engine })}
        />
      </Row>
      {!sttCloud ? null : (
        <Row
          title={CALL_ROW.model}
          sub={
            <ListLine step="stt" engine={sttEngine as DirectSttEngine} testid={`${id}-stt-model`} />
          }
          testid={`${id}-stt-model-row`}
        >
          <ListSelect
            label="Speech to text model"
            options={steps.sttModel.options}
            value={steps.sttModel.value}
            {...labelProp(modelLabel(sttEngine))}
            testid={`${id}-stt-model`}
            onChange={(model) => change({ step: 'sttModel', model })}
          />
        </Row>
      )}
      <AgentRow />
      <Row title={CALL_ROW.textToSpeech} testid={`${id}-tts-row`} className="stack set-row-choices">
        <Pills
          label={CALL_ROW.textToSpeech}
          options={steps.tts.options.map((o) => o.engine)}
          labels={Object.fromEntries(steps.tts.options.map((o) => [o.engine, o.label]))}
          value={ttsEngine}
          testid={`${id}-tts`}
          onChange={(engine) => change({ step: 'tts', engine })}
        />
      </Row>
      {ttsEngine === 'device' ? <LocalTtsDownload /> : null}
      {!ttsCloud ? null : (
        <Row
          title={CALL_ROW.model}
          sub={
            <ListLine step="tts" engine={ttsEngine as DirectTtsEngine} testid={`${id}-tts-model`} />
          }
          testid={`${id}-tts-model-row`}
        >
          <ListSelect
            label="Text to speech model"
            options={steps.ttsModel.options}
            value={steps.ttsModel.value}
            {...labelProp(modelLabel(ttsEngine))}
            testid={`${id}-tts-model`}
            onChange={(model) => change({ step: 'ttsModel', model })}
          />
        </Row>
      )}
      {!ttsCloud || steps.ttsModel.value === undefined ? null : (
        <Row title={CALL_ROW.voice} testid={`${id}-voice-row`}>
          <ListSelect
            label={CALL_ROW.voice}
            options={steps.voice.options}
            value={steps.voice.value}
            labelOf={(id) => steps.voice.names[id] ?? id}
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
            testid={id}
            onChange={(sound) => change({ step: 'sound', sound })}
          />
        </Disclosure>
      ) : null}
    </>
  );
}

/**
 * The one setup's rows, checked against the device Settings is open on: its own
 * engines and the account's cloud ones, as it last reported them. A device
 * that has not reported says so in their place.
 */
export function DirectCallRows(): JSX.Element {
  const { devices } = useDevices();
  const report = devices?.find((d) => d.isCurrent)?.speechEngines;
  if (devices === null) return <SettingsWait />;
  if (!report) {
    return (
      <Note testid="direct-unreported">This device has not reported its speech engines yet.</Note>
    );
  }
  return <Steps report={report} />;
}

function ThresholdSlider({
  value,
  min,
  max,
  step,
  label,
  testid,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  testid: string;
  onCommit: (value: number) => void;
}): JSX.Element {
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  const commit = (): void => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== value) onCommit(draft);
  };
  return (
    <span className="set-slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        aria-label={label}
        data-testid={testid}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="set-unit" data-testid={`${testid}-label`}>
        {shown.toFixed(2)}
      </span>
    </span>
  );
}

/** Deepgram Flux's eager end of turn (spec/07 § Direct calls): off by default, with its own threshold once on. */
export function FluxEagerRow(): JSX.Element {
  const eager = usePreference((p) => directCallFluxSettings(p).eagerEotThreshold);
  return (
    <Row
      title="Flux eager end of turn"
      sub="Flux says early when you may have finished, and again if you carry on. Patch only logs it. Off by default."
      testid="flux-eager-row"
      className="stack set-row-choices"
    >
      <Toggle
        checked={eager !== undefined}
        ariaLabel="Flux eager end of turn"
        testid="flux-eager-enabled"
        onChange={(on) =>
          void saveSettings('Flux eager end of turn', {
            directCallFluxEagerEotThreshold: on ? FLUX_EAGER_EOT_THRESHOLD_MIN + 0.2 : null,
          })
        }
      />
      {eager !== undefined ? (
        <ThresholdSlider
          value={eager}
          min={FLUX_EAGER_EOT_THRESHOLD_MIN}
          max={FLUX_EAGER_EOT_THRESHOLD_MAX}
          step={0.05}
          label="Flux eager end-of-turn confidence"
          testid="flux-eager-threshold"
          onCommit={(n) =>
            void saveSettings('Flux eager end of turn', { directCallFluxEagerEotThreshold: n })
          }
        />
      ) : null}
    </Row>
  );
}
