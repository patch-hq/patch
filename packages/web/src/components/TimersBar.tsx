// TimersBar — the timers and alarms Patch is keeping, in flow under the top of
// the shell (spec/16 § Timers and alarms). Each counts down against the clock
// from `endsAt`; a ringing one sounds until it is stopped.

import { useEffect, useState, type JSX } from 'react';
import { Pause, Play, X } from 'lucide-react';
import type { Timer } from '@patch/wire';
import { useTimersStore } from '../stores/timersStore.js';
import { startAlarm } from '../lib/alarmSound.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';

export function clockLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${String(h)}:${two(m)}:${two(s)}` : `${String(m)}:${two(s)}`;
}

function TimerRow({ timer, now }: { timer: Timer; now: number }): JSX.Element {
  const act = useTimersStore((s) => s.act);
  const ringing = timer.state === 'ringing';
  const paused = timer.state === 'paused';
  const name = timer.label !== '' ? timer.label : timer.kind === 'alarm' ? 'Alarm' : 'Timer';
  const left = paused ? timer.leftMs! : timer.endsAt - now;
  return (
    <div
      className={`timer-row${ringing ? ' ringing' : ''}`}
      data-testid="timer-row"
      data-state={timer.state}
    >
      <span className="timer-name">{name}</span>
      <span className="timer-left" data-testid="timer-left">
        {ringing ? 'Done' : clockLeft(left)}
      </span>
      {!ringing && timer.kind === 'timer' && (
        <button
          type="button"
          className="timer-btn"
          data-testid={paused ? 'timer-resume' : 'timer-pause'}
          aria-label={paused ? `Resume ${name}` : `Pause ${name}`}
          onClick={() => void act({ action: 'update', timer: timer.id, paused: !paused })}
        >
          {paused ? <Play size={14} aria-hidden /> : <Pause size={14} aria-hidden />}
        </button>
      )}
      <button
        type="button"
        className="timer-btn"
        data-testid="timer-cancel"
        aria-label={ringing ? `Stop ${name}` : `Cancel ${name}`}
        onClick={() => void act({ action: 'cancel', timer: timer.id })}
      >
        {ringing ? 'Stop' : <X size={14} aria-hidden />}
      </button>
    </div>
  );
}

/** Whether the page is on screen; a hidden desktop window is rung by the shell instead. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const on = (): void => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

export function TimersBar(): JSX.Element | null {
  const timers = useTimersStore((s) => s.timers);
  const [now, setNow] = useState(() => Date.now());
  const ringing = timers.some((t) => t.state === 'ringing');
  useEffect(() => {
    if (timers.length === 0) return;
    setNow(Date.now());
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [timers.length]);
  // In the desktop app a hidden window is rung natively by the shell (page
  // timers are throttled there), so the page sounds only while it is visible:
  // one ring, never two.
  const pageVisible = usePageVisible();
  const sounds = ringing && (getDesktopBridge()?.timersChanged === undefined || pageVisible);
  useEffect(() => (sounds ? startAlarm() : undefined), [sounds]);
  if (timers.length === 0) return null;
  return (
    <div className="timers-bar" data-testid="timers-bar" role="status">
      {timers.map((t) => (
        <TimerRow key={t.id} timer={t} now={now} />
      ))}
    </div>
  );
}
