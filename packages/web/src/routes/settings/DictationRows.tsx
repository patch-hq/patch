// Settings → Dictation (spec/07 § Dictation engines): where this device's words
// come from, tidy-up, when a dictation sends, and the dictate shortcut. Every
// other signed-in device keeps its own engine, listed under Other devices.
// Meetings have their own page (MeetingsPage).

import { saveSettings, useAccountKeys, usePreference } from '@patch/client';
import type { JSX } from 'react';
import { SetupLine } from '../../components/SetupLine.js';
import { useEffect, useState } from 'react';
import { AudioLines } from 'lucide-react';
import {
  SPEECH_TO_TEXT_LABEL,
  SpeechToTextEngine,
  backendSetupLine,
  dictationIsLive,
  tidyApplies,
  type AudioSurfaceKind,
  type DictationConfig,
  type DictationEngine,
} from '@patch/wire/audio';
import { type Open } from '@patch/wire';
import { useUiStore } from '../../stores/uiStore.js';
import { chordFromEvent, chordGlyphs } from '../../lib/dictateChord.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { shortcutLabel } from '../../lib/shortcuts.js';

import { pickerIds, pickerLabels, pickerProviders } from '@patch/wire/providerPickers';
import { useDevices, type LinkedDevice } from './DevicesRows.js';
import { Disclosure, Pills, Row, SettingsWait } from './ui.js';
import { useAppTasksStore } from '../../stores/appTasksStore.js';
import {
  LOCAL_DICTATION_TASK,
  downloadLocalDictationModel,
} from '../../lib/localDictationModel.js';

const DICTATION_LABELS = pickerLabels<DictationEngine>(pickerProviders('dictation'));

/** The Live mark on each engine that transcribes word by word as you speak; its words show on hover. */
const LIVE_HINT = 'Live: words appear as you speak';
const DICTATION_BADGES: Partial<Record<Open<DictationEngine>, JSX.Element>> = Object.fromEntries(
  pickerIds<DictationEngine>(pickerProviders('dictation'))
    .filter((id) => dictationIsLive(id))
    .map((id) => [
      id,
      <span
        key="live"
        className="set-live"
        data-testid="dictation-live-chip"
        role="img"
        aria-label={LIVE_HINT}
        title={LIVE_HINT}
      >
        <AudioLines aria-hidden="true" />
      </span>,
    ]),
);

/** Devices that dictate: phones, desktop apps and browsers. */
const DICTATING_KINDS = new Set(['mobile', 'desktop', 'web']);

/**
 * The engine shown for a device: its own choice, or — until it has made one —
 * the engine its kind runs on. A stored choice the device cannot run is shown
 * as it is (the device refuses dictation and says so) rather than masked.
 */
function dictationEngineShown(
  dictation: DictationConfig,
  kind: AudioSurfaceKind,
  surfaceId: string,
  deviceDictation: Record<string, Open<DictationEngine>>,
): Open<DictationEngine> {
  return deviceDictation[surfaceId] ?? (kind === 'mobile' ? dictation.phone : dictation.computer);
}

/** What the dictating devices are set to, and which of them is this one. */
function useDictationDevices(): {
  here: LinkedDevice | undefined;
  others: LinkedDevice[];
  loading: boolean;
  engineOf: (d: LinkedDevice) => Open<DictationEngine>;
} {
  const dictation = usePreference((p) => p.voiceConfig.dictation);
  const deviceDictation = usePreference((p) => p.deviceDictation) ?? {};
  const { devices } = useDevices();
  const dictating = (devices ?? []).filter((d) => DICTATING_KINDS.has(d.surfaceKind));
  return {
    here: dictating.find((d) => d.isCurrent),
    others: dictating.filter((d) => !d.isCurrent),
    loading: devices === null,
    engineOf: (d) =>
      dictationEngineShown(
        dictation,
        d.surfaceKind as AudioSurfaceKind,
        d.surfaceId,
        deviceDictation,
      ),
  };
}

/** Where dictation's words come from: this device's engine, and the other devices'. */
export function DictationEnginesRows(): JSX.Element {
  const deviceDictation = usePreference((p) => p.deviceDictation) ?? {};
  const accountKeys = useAccountKeys();
  const { here, others, loading, engineOf } = useDictationDevices();
  const keys = (engine: Open<DictationEngine>, testid: string): JSX.Element | undefined => {
    const status = accountKeys === null ? null : backendSetupLine(engine, accountKeys);
    return status ? <SetupLine text={status} testid={testid} /> : undefined;
  };
  const engineRow = (d: LinkedDevice, title: string): JSX.Element => {
    const kind = d.surfaceKind as AudioSurfaceKind;
    const engine = engineOf(d);
    return (
      <Row
        key={d.surfaceId}
        title={title}
        sub={
          engine === 'local' ? (
            d.isCurrent ? (
              <LocalSttStatus />
            ) : undefined
          ) : (
            keys(engine, `dictation-${d.surfaceId}-keys`)
          )
        }
        testid={`dictation-device-${d.surfaceId}`}
        className="stack set-row-choices"
      >
        <Pills
          label={`${d.label} dictation`}
          options={pickerIds<DictationEngine>(pickerProviders('dictation', { surfaceKind: kind }))}
          labels={DICTATION_LABELS}
          badges={DICTATION_BADGES}
          value={engine}
          testid={`dictation-device-${d.surfaceId}-engine`}
          onChange={(next) =>
            void saveSettings('Dictation', {
              deviceDictation: { ...deviceDictation, [d.surfaceId]: next },
            })
          }
        />
      </Row>
    );
  };
  return (
    <>
      {loading ? <SettingsWait /> : null}
      {here !== undefined ? engineRow(here, 'This device') : null}
      {others.length > 0 ? (
        <Disclosure title="Other devices" summary={`${others.length}`} testid="dictation-others">
          {others.map((d) => engineRow(d, d.label))}
        </Disclosure>
      ) : null}
    </>
  );
}

/** Whether each phrase is tidied up by a speech-to-text engine, for engines that can be. */
export function DictationTidyRow(): JSX.Element | null {
  const voiceConfig = usePreference((p) => p.voiceConfig);
  const { here, engineOf } = useDictationDevices();
  if (here === undefined || !tidyApplies(engineOf(here))) return null;
  const { dictation } = voiceConfig;
  return (
    <Row
      title="Tidy up each phrase with"
      testid="dictation-tidy-row"
      className="stack set-row-choices"
    >
      <Pills
        label="Tidy up each phrase with"
        options={['off', ...SpeechToTextEngine.options] as const}
        labels={{ off: 'Off', ...SPEECH_TO_TEXT_LABEL }}
        value={dictation.tidy ? voiceConfig.speechToText : 'off'}
        testid="dictation-tidy"
        onChange={(next) => {
          // One speech-to-text setting: choosing an engine here sets it for calls and notes too.
          const config =
            next === 'off'
              ? { ...voiceConfig, dictation: { ...dictation, tidy: false } }
              : { ...voiceConfig, speechToText: next, dictation: { ...dictation, tidy: true } };
          void saveSettings('Dictation', { voiceConfig: config });
        }}
      />
    </Row>
  );
}

/**
 * The dictate chord, per host (lib/dictateChord.ts). "Change" listens for
 * the next chord with ⌘/Ctrl in it; Esc leaves the old one. The listener runs
 * in the capture phase and stops the event there, so the chord being recorded
 * doesn't also fire whatever it is bound to.
 */
export function DictateChordRow(): JSX.Element {
  const chord = useUiStore((s) => s.dictateChord);
  const setChord = useUiStore((s) => s.setDictateChord);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    if (!recording) return;
    function onKey(e: KeyboardEvent): void {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecording(false);
        return;
      }
      const next = chordFromEvent(e);
      if (!next) return;
      setChord(next);
      setRecording(false);
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, setChord]);

  return (
    <Row title="Dictate">
      <kbd className="set-chord" data-testid="dictate-chord">
        {recording ? 'Press keys…' : shortcutLabel(chordGlyphs(chord))}
      </kbd>
      <button
        type="button"
        className="btn"
        data-testid="dictate-chord-change"
        aria-pressed={recording}
        onClick={() => setRecording(!recording)}
      >
        {recording ? 'Cancel' : 'Change'}
      </button>
    </Row>
  );
}

/**
 * "Parakeet on this computer": whether the desktop app has its own copy of the
 * models, and the download when it has not. In a browser there is nothing to
 * download into, and the line says so.
 */
function LocalSttStatus(): JSX.Element {
  const stt = getDesktopBridge()?.localStt;
  const [status, setStatus] = useState<{ installed: boolean; downloadBytes: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The download is a background task (the bell shows it too); this line reads the same one.
  const task = useAppTasksStore((s) => s.tasks.find((t) => t.id === LOCAL_DICTATION_TASK));
  const taskGone = task === undefined;
  useEffect(() => {
    if (!stt) return;
    stt.status().then(setStatus, (e: Error) => setError(e.message));
  }, [stt, taskGone]);
  if (!stt) {
    return (
      <span className="set-sub-line set-sub-error" data-testid="dictation-local-status">
        Only runs in the desktop app. Sessions from a browser are refused.
      </span>
    );
  }
  const download = (): void => {
    setError(null);
    void downloadLocalDictationModel();
  };
  const mb = (n: number): string => `${Math.round(n / 1_000_000)} MB`;
  return (
    <span className="set-sub-line" data-testid="dictation-local-status">
      {error !== null ? <span className="set-sub-error">{error} </span> : null}
      {task?.state === 'failed' ? <span className="set-sub-error">{task.error} </span> : null}
      {task?.state === 'running' ? (
        `Downloading ${task.figure ?? ''}`.trim()
      ) : status === null ? (
        'Checking this computer…'
      ) : status.installed ? (
        'Downloaded on this computer'
      ) : (
        <>
          Not downloaded ({mb(status.downloadBytes)}).{' '}
          <button
            type="button"
            className="btn"
            data-testid="dictation-local-download"
            onClick={download}
          >
            Download
          </button>
        </>
      )}
    </span>
  );
}
