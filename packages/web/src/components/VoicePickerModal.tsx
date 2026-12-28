// Choosing the account's voice (spec/07 § Read aloud): one list of every engine with what each
// still needs. Saving turns Read aloud on; Cancel changes nothing. The typed key lives only in
// this component, so it is gone when the window closes.

import { useState, type JSX } from 'react';
import { errorCopy, type TtsBackendId } from '@patch/wire';
import {
  VOICE_ACTION,
  saveVoiceChoice,
  useVoiceEngine,
  usePresenceStore,
  useVoiceChoices,
} from '@patch/client';
import { sendToHost } from '../routes/settings/hostWrite.js';
import { useUiStore } from '../stores/uiStore.js';
import { useVoicePickerStore } from '../stores/voicePickerStore.js';
import { Modal } from './Modal.js';
import { Select } from './Select.js';

function sendToHostById(hostId: string, event: Parameters<typeof sendToHost>[1]): boolean {
  const host = usePresenceStore.getState().hosts[hostId];
  if (host === undefined) throw new Error('That computer is no longer known');
  return sendToHost(host, event);
}

function VoicePicker(): JSX.Element {
  const close = useVoicePickerStore((s) => s.close);
  const choices = useVoiceChoices();
  const [engine, setEngine] = useState<string>(useVoiceEngine());
  const [voices, setVoices] = useState<Partial<Record<TtsBackendId, string>>>({});
  const [key, setKey] = useState('');
  const [hostId, setHostId] = useState<string>();
  const [busy, setBusy] = useState(false);

  const choice = choices.find((c) => c.engine === engine);
  const targets = choice?.needs.kind === 'download' ? choice.needs.targets : [];
  const target = targets.find((t) => t.hostId === hostId) ?? targets[0];
  const voice = choice === undefined ? undefined : (voices[choice.engine] ?? choice.voice);
  const ready =
    choice !== undefined &&
    !busy &&
    (choice.needs.kind !== 'key' || key.trim() !== '') &&
    (choice.needs.kind !== 'download' || target !== undefined);

  async function save(): Promise<void> {
    if (choice === undefined || !ready) return;
    setBusy(true);
    try {
      if (await saveVoiceChoice(choice, { voice, key, target }, sendToHostById)) close();
      setKey('');
    } catch (e) {
      useUiStore.getState().pushError(errorCopy.failed('save'), { detail: e as Error });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      testId="voice-picker"
      label="Choose a voice"
      className="fs-modal fs-picker"
      onClose={busy ? null : close}
      onSubmit={() => void save()}
    >
      <h2>Choose a voice</h2>
      <p className="fs-intro">
        Reads messages, spoken alerts and chat calls. Change it any time in Settings → Read aloud.
      </p>
      <div className="fs-choices" role="radiogroup" aria-label="Voice engine">
        {choices.map((c) => {
          const on = c.engine === engine;
          const hintTarget = on
            ? target
            : c.needs.kind === 'download'
              ? c.needs.targets[0]
              : undefined;
          return (
            <label
              key={c.engine}
              className={`fs-choice${on ? ' checked' : ''}`}
              data-testid={`voice-picker-${c.engine}`}
            >
              <input
                type="radio"
                name="voice-engine"
                checked={on}
                onChange={() => {
                  setEngine(c.engine);
                  setKey('');
                }}
              />
              <span>
                <span className="fs-choice-title">{c.title}</span>
                <span className="fs-hint">{c.hint(hintTarget)}</span>
                {on && c.voices.length > 0 ? (
                  <Select
                    className="fs-voice"
                    aria-label="Voice"
                    data-testid="voice-picker-voice"
                    value={voice ?? ''}
                    onChange={(e) => setVoices({ ...voices, [c.engine]: e.target.value })}
                  >
                    {c.voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </Select>
                ) : null}
                {on && c.needs.kind === 'key' ? (
                  <input
                    type="password"
                    className="fs-key"
                    data-testid="voice-picker-key"
                    aria-label={c.needs.label}
                    placeholder={c.needs.label}
                    autoComplete="off"
                    value={key}
                    autoFocus
                    onChange={(e) => setKey(e.target.value)}
                  />
                ) : null}
                {on && targets.length > 1 ? (
                  <Select
                    className="fs-voice"
                    aria-label="Computer to download to"
                    data-testid="voice-picker-target"
                    value={target?.hostId}
                    onChange={(e) => setHostId(e.target.value)}
                  >
                    {targets.map((t) => (
                      <option key={t.hostId} value={t.hostId}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
      <div className="fs-footer">
        <button
          type="button"
          className="fs-later"
          data-testid="voice-picker-cancel"
          disabled={busy}
          onClick={close}
        >
          Cancel
        </button>
        <button
          type="button"
          className="welcome-primary"
          data-testid="voice-picker-save"
          disabled={!ready}
          onClick={() => void save()}
        >
          {VOICE_ACTION[choice?.needs.kind ?? 'nothing']}
        </button>
      </div>
    </Modal>
  );
}

export function VoicePickerModal(): JSX.Element | null {
  return useVoicePickerStore((s) => s.open) ? <VoicePicker /> : null;
}
