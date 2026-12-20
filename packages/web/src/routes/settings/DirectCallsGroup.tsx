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
  DEFAULT_TURN_END_QUIET_MS,
  directCallVadSettings,
  speechTuningIsCustom,
  sttLogprobThreshold,
  sttNoSpeechThreshold,
} from '@patch/wire/silero-vad';
import { directCallTurnComplete } from '@patch/wire/smart-turn';
import {
  directCallFluxSettings,
  FLUX_EAGER_EOT_THRESHOLD_MAX,
  FLUX_EAGER_EOT_THRESHOLD_MIN,
  FLUX_EOT_THRESHOLD_MAX,
  FLUX_EOT_THRESHOLD_MIN,
  FLUX_EOT_TIMEOUT_MS_MAX,
  FLUX_EOT_TIMEOUT_MS_MIN,
} from '@patch/wire/flux';
import { CALL_ROW, CHATS_OWN_AGENT, type CatalogProvider } from '@patch/wire/audio';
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
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { patchShared } from './sharedWrite.js';
import { useDevices } from './DevicesPage.js';
import { useChatStore } from '../../stores/chatStore.js';
import { Disclosure, Note, Pills, Row } from './ui.js';
import { NumberInput } from './NumberInput.js';
import { Toggle } from '../../components/Toggle.js';
import { PromptLink } from './PromptLink.js';
import {} from '@patch/wire';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { LOCAL_TTS_TASK, downloadLocalTtsModel } from '../../lib/localTtsModel.js';
import { useAppTasksStore } from '../../stores/appTasksStore.js';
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
  const setup = usePreferencesStore((s) => s.preferences.directCall);
  const tones = usePreferencesStore((s) => s.preferences.voiceTones);
  const steps = directCallSteps(report, setup, tones);
  const id = 'direct';
  const change = (c: DirectCallChange): void =>
    void patchShared('direct calls', { directCall: changeDirectCall(steps, c) });
  const pickedStt = steps.stt.engine;
  const sttEngine =
    pickedStt !== undefined && DirectSttChoice.isKnown(pickedStt) ? pickedStt : undefined;
  // A choice made on a newer build that this one does not know is not offered as
  // selected; the setup's problem line says to update the app.
  const picked = steps.tts.engine;
  const ttsEngine = picked !== undefined && DirectTtsChoice.isKnown(picked) ? picked : undefined;
  const sttCloud = sttEngine !== undefined && sttEngine !== 'device';
  const ttsCloud = ttsEngine !== undefined && ttsEngine !== 'device';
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
            disabled={false}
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
  if (devices === null) return <Note>Loading…</Note>;
  if (!report) {
    return (
      <Note testid="direct-unreported">This device has not reported its speech engines yet.</Note>
    );
  }
  return <Steps report={report} />;
}

function ThresholdSlider({
  value,
  disabled,
  min,
  max,
  step,
  label,
  testid,
  onCommit,
}: {
  value: number;
  disabled: boolean;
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
        disabled={disabled}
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

/**
 * How a direct call hands over to the agent (spec/07 § Direct calls): how much
 * speech over a reply interrupts it, and how long a quiet ends the turn.
 */
/** How Deepgram Flux ends a turn (spec/07 § Direct calls): its own end-of-turn parameters. */
export function FluxRows(): JSX.Element {
  const prefs = usePreferencesStore((s) => s.preferences);
  const loaded = usePreferencesStore((s) => s.loaded);
  const flux = directCallFluxSettings(prefs);
  const eager = flux.eagerEotThreshold;
  return (
    <>
      <Row
        title="Flux end-of-turn confidence"
        sub="How sure Flux must be that you have finished. Higher waits longer. Deepgram's default is 0.7."
        testid="flux-eot-threshold-row"
        className="stack set-row-choices"
      >
        <ThresholdSlider
          value={flux.eotThreshold}
          disabled={!loaded}
          min={FLUX_EOT_THRESHOLD_MIN}
          max={FLUX_EOT_THRESHOLD_MAX}
          step={0.05}
          label="Flux end-of-turn confidence"
          testid="flux-eot-threshold"
          onCommit={(n) => void patchShared('Flux end of turn', { directCallFluxEotThreshold: n })}
        />
      </Row>
      <Row
        title="Flux eager end of turn"
        sub="Flux says early when you may have finished, and again if you carry on. Patch only logs it. Off by default."
        testid="flux-eager-row"
        className="stack set-row-choices"
      >
        <Toggle
          checked={eager !== undefined}
          disabled={!loaded}
          ariaLabel="Flux eager end of turn"
          testid="flux-eager-enabled"
          onChange={(on) =>
            void patchShared('Flux eager end of turn', {
              directCallFluxEagerEotThreshold: on ? FLUX_EAGER_EOT_THRESHOLD_MIN + 0.2 : null,
            })
          }
        />
        {eager !== undefined ? (
          <ThresholdSlider
            value={eager}
            disabled={!loaded}
            min={FLUX_EAGER_EOT_THRESHOLD_MIN}
            max={FLUX_EAGER_EOT_THRESHOLD_MAX}
            step={0.05}
            label="Flux eager end-of-turn confidence"
            testid="flux-eager-threshold"
            onCommit={(n) =>
              void patchShared('Flux eager end of turn', { directCallFluxEagerEotThreshold: n })
            }
          />
        ) : null}
      </Row>
      <Row
        title="Flux silence limit"
        sub="Quiet after which Flux ends the turn whatever it thinks. Deepgram's default is 5000."
        testid="flux-eot-timeout-row"
      >
        <NumberInput
          value={flux.eotTimeoutMs}
          integer
          min={FLUX_EOT_TIMEOUT_MS_MIN}
          max={FLUX_EOT_TIMEOUT_MS_MAX}
          ariaLabel="Flux silence limit (milliseconds)"
          testid="flux-eot-timeout"
          disabled={!loaded}
          onCommit={(next) =>
            void patchShared('Flux silence limit', { directCallFluxEotTimeoutMs: next })
          }
        />
        <span className="set-unit">ms</span>
      </Row>
    </>
  );
}

export function DirectCallSpeechRows(): JSX.Element {
  const prefs = usePreferencesStore((s) => s.preferences);
  const loaded = usePreferencesStore((s) => s.loaded);
  // Flux ends turns itself and tells when speech starts: the quiet timer, Smart Turn and the speech-length rows do not apply.
  if (prefs.directCall?.stt.engine === 'deepgram-flux') return <FluxRows />;
  const { interruptMinSpeechMs, pauseMs, endBand } = directCallVadSettings(prefs);
  const turnEndQuietMs = prefs.directCallTurnEndQuietMs ?? DEFAULT_TURN_END_QUIET_MS;
  const turnEndQuietEnabled = prefs.directCallTurnEndQuietEnabled !== false;
  return (
    <>
      <Row
        title="Speech needed to interrupt"
        sub="How long you must speak over the agent to stop it."
        testid="direct-interrupt-row"
      >
        <NumberInput
          value={interruptMinSpeechMs}
          integer
          min={0}
          ariaLabel="Speech to interrupt"
          testid="direct-interrupt"
          disabled={!loaded}
          onCommit={(next) =>
            void patchShared('interrupt speech', { directCallInterruptMinSpeechMs: next })
          }
        />
        <span className="set-unit">ms</span>
      </Row>
      <Row
        title="Speech ends below the threshold by"
        sub="How far a soft syllable can dip under the speech threshold before it counts as a pause."
        testid="direct-end-band-row"
        className="stack set-row-choices"
      >
        <ThresholdSlider
          value={endBand}
          disabled={!loaded}
          min={DIRECT_CALL_END_BAND_MIN}
          max={DIRECT_CALL_END_BAND_MAX}
          step={0.05}
          label="Speech end band"
          testid="direct-end-band"
          onCommit={(n) => void patchShared('speech end band', { directCallEndBand: n })}
        />
      </Row>
      <Row
        title="Pause before checking"
        sub="Quiet after you speak before Patch checks whether you have finished."
        testid="direct-pause-row"
      >
        <NumberInput
          value={pauseMs}
          integer
          min={0}
          ariaLabel="Pause before checking"
          testid="direct-pause"
          disabled={!loaded}
          onCommit={(next) =>
            void patchShared('pause before checking', { directCallPauseMs: next })
          }
        />
        <span className="set-unit">ms</span>
      </Row>
      <Row
        title="Wait before replying"
        sub="Quiet after which what you said is sent even if you may not be finished. Off, only Smart Turn decides."
        testid="direct-turn-end-row"
      >
        <Toggle
          checked={turnEndQuietEnabled}
          disabled={!loaded}
          ariaLabel="Wait before replying"
          testid="direct-turn-end-enabled"
          onChange={(on) =>
            void patchShared('wait before replying', { directCallTurnEndQuietEnabled: on })
          }
        />
        {turnEndQuietEnabled ? (
          <>
            <NumberInput
              value={turnEndQuietMs}
              integer
              min={0}
              ariaLabel="Wait before replying (milliseconds)"
              testid="direct-turn-end"
              disabled={!loaded}
              onCommit={(next) =>
                void patchShared('wait before replying', { directCallTurnEndQuietMs: next })
              }
            />
            <span className="set-unit">ms</span>
          </>
        ) : null}
      </Row>
    </>
  );
}

/**
 * What counts as speech, for every way the microphone is listened to (spec/07 §
 * Direct calls, hands-free, dictation): Silero VAD's threshold, the least speech
 * that counts, Smart Turn's finished threshold, and the no-speech confidence.
 */
export function SpeechDetectionRows(): JSX.Element {
  const prefs = usePreferencesStore((s) => s.preferences);
  const loaded = usePreferencesStore((s) => s.loaded);
  const { threshold, minSpeechMs } = directCallVadSettings(prefs);
  const turnComplete = directCallTurnComplete(prefs);
  const noSpeech = sttNoSpeechThreshold(prefs);
  const logprob = sttLogprobThreshold(prefs);
  return (
    <>
      <Row
        title="Speech sensitivity threshold"
        sub="Higher ignores more background noise but may miss quiet speech."
        testid="direct-vad-threshold-row"
        className="stack set-row-choices"
      >
        <ThresholdSlider
          value={threshold}
          disabled={!loaded}
          min={DIRECT_CALL_VAD_THRESHOLD_MIN}
          max={DIRECT_CALL_VAD_THRESHOLD_MAX}
          step={0.05}
          label="Speech threshold"
          testid="direct-vad-threshold"
          onCommit={(n) => void patchShared('speech threshold', { directCallVadThreshold: n })}
        />
      </Row>
      <Row title="Shortest speech that counts" testid="direct-vad-min-speech-row">
        <NumberInput
          value={minSpeechMs}
          integer
          min={0}
          ariaLabel="Shortest speech"
          testid="direct-vad-min-speech"
          disabled={!loaded}
          onCommit={(next) => void patchShared('shortest speech', { directCallMinSpeechMs: next })}
        />
        <span className="set-unit">ms</span>
      </Row>
      <Row
        title="Finished-speaking threshold"
        sub="Smart Turn's confidence that you have finished before what you said is sent. Higher waits longer."
        testid="direct-turn-complete-row"
        className="stack set-row-choices"
      >
        <ThresholdSlider
          value={turnComplete}
          disabled={!loaded}
          min={DIRECT_CALL_TURN_COMPLETE_MIN}
          max={DIRECT_CALL_TURN_COMPLETE_MAX}
          step={0.01}
          label="Finished threshold"
          testid="direct-turn-complete"
          onCommit={(n) => void patchShared('finished threshold', { directCallTurnComplete: n })}
        />
      </Row>
      <Row
        title="No-speech confidence"
        sub="A transcribed segment the speech model itself rates this likely to be silence or noise is dropped. Lower drops more."
        testid="stt-no-speech-row"
      >
        <NumberInput
          value={noSpeech}
          min={STT_NO_SPEECH_THRESHOLD_MIN}
          max={STT_NO_SPEECH_THRESHOLD_MAX}
          ariaLabel="No-speech confidence"
          testid="stt-no-speech"
          disabled={!loaded}
          onCommit={(next) =>
            void patchShared('no-speech confidence', { sttNoSpeechThreshold: next })
          }
        />
      </Row>
      <Row
        title="Word confidence"
        sub="A transcribed segment whose words the speech model is less sure of than this is dropped. Higher drops more."
        testid="stt-logprob-row"
      >
        <NumberInput
          value={logprob}
          max={STT_LOGPROB_THRESHOLD_MAX}
          ariaLabel="Word confidence"
          testid="stt-logprob"
          disabled={!loaded}
          onCommit={(next) => void patchShared('word confidence', { sttLogprobThreshold: next })}
        />
      </Row>
    </>
  );
}

/** The thresholds and timings behind speech detection, folded away: the defaults suit most people. */
export function FineTuning(): JSX.Element {
  const prefs = usePreferencesStore((s) => s.preferences);
  return (
    <Disclosure
      title="Fine tuning"
      summary={speechTuningIsCustom(prefs) ? 'Custom' : 'Default'}
      testid="speech-fine-tuning"
    >
      <SpeechDetectionRows />
      {prefs.callMode === 'direct' ? <DirectCallSpeechRows /> : null}
    </Disclosure>
  );
}

/** What the chat's agent is told on each turn spoken on a direct call (spec/07 § Direct calls). */
export function DirectCallReplyRow(): JSX.Element {
  return <PromptLink id="voice.direct-call-reply" title="How the agent answers on a call" />;
}
