// The desktop shell rings a timer natively while its window is hidden, where a
// page's own timers are throttled (spec/16 § Timers and alarms). The page owns
// the socket and the credential, so it hands every change in the timers to the
// shell, and cancels a timer when the shell's notification is Stopped. No-op in
// a browser.

import { getDesktopBridge } from './desktopBridge.js';
import { useTimersStore } from '../stores/timersStore.js';

export function initDesktopTimers(): () => void {
  const bridge = getDesktopBridge();
  if (!bridge?.timersChanged) return () => undefined;
  const send = bridge.timersChanged.bind(bridge);
  send(useTimersStore.getState().timers);
  const offStore = useTimersStore.subscribe((s, prev) => {
    if (s.timers !== prev.timers) send(s.timers);
  });
  const offStop = bridge.onTimerStop?.(({ timerId }) => {
    void useTimersStore.getState().act({ action: 'cancel', timer: timerId });
  });
  return () => {
    offStore();
    offStop?.();
  };
}
