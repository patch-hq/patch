// The call bar's audio device picker: the microphones and the speakers or headphones the
// browser lists, the ones the call is really on lit, and a press moves the live call to
// another (spec/07 § The call's audio devices). It is the web and desktop counterpart of the
// phone call strip's output picker.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Check, Headphones } from 'lucide-react';
import { errorCopy } from '@patch/wire';
import {
  chooseCallInput,
  chooseCallOutput,
  useCallAudio,
  type CallDevice,
} from '../lib/callAudio.js';
import { useUiStore } from '../stores/uiStore.js';

function Group({
  title,
  testId,
  devices,
  current,
  onPick,
  note,
}: {
  title: string;
  testId: string;
  devices: CallDevice[];
  current: string | null;
  onPick: (id: string) => void;
  note?: string;
}): JSX.Element {
  return (
    <div role="group" aria-label={title} data-testid={testId}>
      <div className="cb-dev-head">{title}</div>
      {devices.map((d) => (
        <button
          key={d.id}
          type="button"
          role="menuitemradio"
          aria-checked={d.id === current}
          className="cb-dev"
          data-testid={`${testId}-item`}
          data-current={d.id === current ? '' : undefined}
          onClick={() => onPick(d.id)}
        >
          <span className="cb-dev-name">{d.label}</span>
          {d.id === current ? <Check size={16} aria-hidden /> : null}
        </button>
      ))}
      {note === undefined ? null : <div className="cb-dev-note">{note}</div>}
    </div>
  );
}

export function CallDevicePicker(): JSX.Element | null {
  const { inputs, outputs, inputId, outputId, canChooseOutput } = useCallAudio();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => {
      if (root.current !== null && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  // Not offered before the browser has listed something to choose between.
  if (inputs.length === 0 && outputs.length === 0) return null;

  const fail = (e: unknown): void =>
    useUiStore
      .getState()
      .pushError(errorCopy.title('callFailed'), { detail: (e as Error).message });

  return (
    <span className="cb-dev-anchor" ref={root}>
      <button
        type="button"
        className={`cb-btn${open ? ' on' : ''}`}
        data-testid="voice-bar-devices"
        aria-label="Microphone and speaker"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Microphone and speaker"
        onClick={() => setOpen((o) => !o)}
      >
        <Headphones size={18} aria-hidden />
      </button>
      {open ? (
        <div className="cb-devices" role="menu" data-testid="voice-bar-device-menu">
          <Group
            title="Speaker"
            testId="call-output"
            devices={outputs}
            current={outputId}
            onPick={(id) => void chooseCallOutput(id).catch(fail)}
            {...(canChooseOutput
              ? {}
              : { note: 'This browser plays the call on the system output only.' })}
          />
          <Group
            title="Microphone"
            testId="call-input"
            devices={inputs}
            current={inputId}
            onPick={(id) => void chooseCallInput(id).catch(fail)}
          />
        </div>
      ) : null}
    </span>
  );
}
