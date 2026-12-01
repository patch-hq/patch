// Settings → Dictation (spec/07 § Dictation engines): where this device's words
// come from, tidy-up, when a dictation sends, and the dictate shortcut. Every
// other signed-in device keeps its own engine, listed under Other devices.
// Meetings have their own page (MeetingsPage).

import type { JSX } from 'react';
import { SetupLine } from '../../components/SetupLine.js';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  SPEECH_TO_TEXT_LABEL,
  SpeechToTextEngine,
  backendSetupLine,
  dictationEnginesFor,
  splitByUse,
  tidyApplies,
  type AudioSurfaceKind,
  type DictationConfig,
  type DictationEngine,
} from '@patch/wire/audio';
import { DICTATION_PAUSE_CHOICES } from '@patch/wire';
import { api } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useAccountKeys } from '../../lib/accountKeys.js';
import { useUiStore } from '../../stores/uiStore.js';
import { chordFromEvent, chordGlyphs } from '../../lib/dictateChord.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { shortcutLabel } from '../../lib/shortcuts.js';
import { Toggle } from '../../components/Toggle.js';
import { patchShared } from './sharedWrite.js';
import { useDevices, type LinkedDevice } from './DevicesPage.js';
import { Disclosure, Group, Note, Pills, Row, SettingsPage } from './ui.js';
import { failed } from '../../lib/errorCopy.js';
import { useAppTasksStore } from '../../stores/appTasksStore.js';
import {
  LOCAL_DICTATION_TASK,
  downloadLocalDictationModel,
} from '../../lib/localDictationModel.js';

export function DictationPage(): JSX.Element {
  return (
    <SettingsPage title="Dictation" testid="settings-dictation">
      <DictateWithGroup />
      <DictationGroup />
      <ShortcutGroup />
    </SettingsPage>
  );
}

const DICTATION_LABELS: Record<DictationEngine, string> = {
  local: 'Parakeet on this computer',
  device: 'Built-in speech',
  deepgram: 'Deepgram',
  elevenlabs: 'ElevenLabs Scribe',
  groq: 'Groq',
  host: 'Parakeet on host',
  whisper: 'Whisper on host',
};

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
  deviceDictation: Record<string, DictationEngine>,
): DictationEngine {
  return deviceDictation[surfaceId] ?? (kind === 'mobile' ? dictation.phone : dictation.computer);
}

/**
 * Where dictation's words come from: this device's engine, tidy-up where the
 * engine has one, the other devices, and the ones no longer in use.
 */
function DictateWithGroup(): JSX.Element {
  const voiceConfig = usePreferencesStore((s) => s.preferences.voiceConfig);
  const deviceDictation = usePreferencesStore((s) => s.preferences.deviceDictation) ?? {};
  const loaded = usePreferencesStore((s) => s.loaded);
  const update = usePreferencesStore((s) => s.update);
  const pushError = useUiStore((s) => s.pushError);
  const { devices } = useDevices();
  const dictation = voiceConfig.dictation;
  const accountKeys = useAccountKeys();
  const dictating = (devices ?? []).filter((d) => DICTATING_KINDS.has(d.surfaceKind));
  const here = dictating.find((d) => d.isCurrent);
  const { active, unused } = splitByUse(
    dictating.filter((d) => !d.isCurrent),
    Date.now(),
  );
  const keys = (engine: DictationEngine, testid: string): JSX.Element | undefined => {
    const status = accountKeys === null ? null : backendSetupLine(engine, accountKeys);
    return status ? <SetupLine text={status} testid={testid} /> : undefined;
  };
  const engineRow = (d: LinkedDevice, title: string): JSX.Element => {
    const kind = d.surfaceKind as AudioSurfaceKind;
    const engine = dictationEngineShown(dictation, kind, d.surfaceId, deviceDictation);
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
          options={dictationEnginesFor(kind)}
          labels={DICTATION_LABELS}
          value={engine}
          disabled={!loaded}
          testid={`dictation-device-${d.surfaceId}-engine`}
          onChange={(next) =>
            void patchShared('dictation', {
              deviceDictation: { ...deviceDictation, [d.surfaceId]: next },
            })
          }
        />
      </Row>
    );
  };
  const hereEngine =
    here === undefined
      ? undefined
      : dictationEngineShown(
          dictation,
          here.surfaceKind as AudioSurfaceKind,
          here.surfaceId,
          deviceDictation,
        );
  const tidyValue = dictation.tidy ? voiceConfig.speechToText : 'off';
  return (
    <Group label="Dictate with" testid="settings-voice-dictation-engines">
      {devices === null ? <Note>Loading…</Note> : null}
      {here !== undefined ? engineRow(here, 'This device') : null}
      {hereEngine !== undefined && tidyApplies(hereEngine) ? (
        <Row
          title="Tidy up each phrase with"
          testid="dictation-tidy-row"
          className="stack set-row-choices"
        >
          <Pills
            label="Tidy up each phrase with"
            options={['off', ...SpeechToTextEngine.options] as const}
            labels={{ off: 'Off', ...SPEECH_TO_TEXT_LABEL }}
            value={tidyValue}
            disabled={!loaded}
            testid="dictation-tidy"
            onChange={(next) => {
              // One speech-to-text setting: choosing an engine here sets it for calls and notes too.
              const config =
                next === 'off'
                  ? { ...voiceConfig, dictation: { ...dictation, tidy: false } }
                  : { ...voiceConfig, speechToText: next, dictation: { ...dictation, tidy: true } };
              void update({ voiceConfig: config }).catch((e: Error) =>
                pushError(failed('settings'), undefined, e.message),
              );
            }}
          />
        </Row>
      ) : null}
      {active.length > 0 ? (
        <Disclosure
          title="Other devices"
          summary={`${active.length} active`}
          testid="dictation-others"
        >
          {active.map((d) => engineRow(d, d.label))}
        </Disclosure>
      ) : null}
      {unused.length > 0 ? <RemoveUnused unused={unused} /> : null}
    </Group>
  );
}

/** Take away the devices not used for a month, together. */
function RemoveUnused({ unused }: { unused: LinkedDevice[] }): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const [busy, setBusy] = useState(false);
  const remove = async (): Promise<void> => {
    setBusy(true);
    try {
      await Promise.all(unused.map((d) => api.revoke(d.surfaceId)));
    } catch (e) {
      pushError(failed('revoke'), undefined, (e as Error).message);
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    }
  };
  return (
    <Row title="">
      <button
        type="button"
        className="set-btn"
        data-testid="dictation-remove-unused"
        disabled={busy}
        onClick={() => void remove()}
      >
        {`Remove ${unused.length} not used for 30 days`}
      </button>
    </Row>
  );
}

/**
 * Dictation mode (spec/07 § Dictation mode): whether Smart Turn decides when
 * the speaker has finished, and the silence that sends regardless.
 */
function DictationGroup(): JSX.Element {
  const pause = usePreferencesStore((s) => s.preferences.dictationPauseSeconds);
  const detect = usePreferencesStore((s) => s.preferences.dictationTurnDetection);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <Group label="When to send" testid="settings-voice-dictation">
      <Row title="Detect when I've finished" testid="dictation-turn-detection">
        <Toggle
          checked={detect}
          disabled={!loaded}
          onChange={(next) => void patchShared('turn detection', { dictationTurnDetection: next })}
          testid="dictation-turn-detection-toggle"
        />
      </Row>
      <Row title={detect ? 'Send anyway after a pause of' : 'Send after a pause of'}>
        <Pills
          label="Dictation pause"
          options={DICTATION_PAUSE_CHOICES}
          labels={Object.fromEntries(DICTATION_PAUSE_CHOICES.map((c) => [c, `${c}s`]))}
          value={String(pause) as (typeof DICTATION_PAUSE_CHOICES)[number]}
          disabled={!loaded}
          testid="dictation-pause"
          onChange={(next) =>
            void patchShared('dictation pause', { dictationPauseSeconds: Number(next) })
          }
        />
      </Row>
    </Group>
  );
}

/**
 * The dictate chord, per host (lib/dictateChord.ts). "Change" listens for
 * the next chord with ⌘/Ctrl in it; Esc leaves the old one. The listener runs
 * in the capture phase and stops the event there, so the chord being recorded
 * doesn't also fire whatever it is bound to.
 */
function ShortcutGroup(): JSX.Element {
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
    <Group label="Shortcut" testid="settings-voice-shortcut">
      <Row title="Dictate">
        <kbd className="set-chord" data-testid="dictate-chord">
          {recording ? 'Press keys…' : shortcutLabel(chordGlyphs(chord))}
        </kbd>
        <button
          type="button"
          className="set-btn"
          data-testid="dictate-chord-change"
          aria-pressed={recording}
          onClick={() => setRecording(!recording)}
        >
          {recording ? 'Cancel' : 'Change'}
        </button>
      </Row>
    </Group>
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
            className="set-btn"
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
