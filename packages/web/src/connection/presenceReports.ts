// What this surface tells the server about itself while connected: whether anyone is at it, what it can run
// for a call, and a periodic re-read of the open chat's running turn.

import type { Connection } from '@patch/client';
import { visibleChatIds } from '../model/select.js';
import { startSpeechEngineReports, type SpeechEngineReporter } from '../lib/direct/engineReport.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import {
  INPUT_REPORT_INTERVAL_MS,
  listenForPageInput,
  onIdleDetectionChange,
  readInputReport,
  startIdleDetection,
} from '../lib/inputPresence.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { statusOf } from '../stores/types.js';

/**
 * How often the open chat is re-read from its cursor while its turn runs. A live detail event that never
 * reaches this surface (a dropped subscription, a lost frame) is otherwise never noticed: the pane freezes mid-turn.
 */
export const RUNNING_RESYNC_MS = 5_000;

export function registerPresenceReports(conn: Connection): void {
  let inputTimer: ReturnType<typeof setInterval> | null = null;
  let resyncTimer: ReturnType<typeof setInterval> | null = null;
  let stopAwayReports: (() => void) | null = null;
  let speechEngines: SpeechEngineReporter | null = null;

  // Typing in another app is exactly what input reports exist to see, so they carry on while the window is hidden.
  const startInputReports = (): void => {
    listenForPageInput();
    if (inputTimer !== null) return;
    const report = (): void => {
      if (!conn.isOpen) return;
      readInputReport().then(
        (event) => conn.safeSend(event),
        (err: unknown) =>
          console.error("[patch] could not read this device's input idle time", err),
      );
    };
    report();
    inputTimer = setInterval(report, INPUT_REPORT_INTERVAL_MS);
    // `away` changing is reported at once: a lock or a lid closing is when the phone should take over.
    stopAwayReports = getDesktopBridge()?.onSystemAwayChange?.(report) ?? null;
    onIdleDetectionChange(report);
    startIdleDetection().catch((err: unknown) =>
      console.error('[patch] could not start idle detection', err),
    );
  };

  const startRunningResync = (): void => {
    resyncTimer ??= setInterval(() => {
      if (!conn.isOpen) return;
      const { chats } = useChatStore.getState();
      for (const chatId of visibleChatIds(useLayoutStore.getState())) {
        if (statusOf(chats[chatId]) === 'running') conn.requestHistory(chatId, { force: true });
      }
    }, RUNNING_RESYNC_MS);
  };

  const stop = (): void => {
    if (inputTimer !== null) {
      stopAwayReports?.();
      stopAwayReports = null;
      onIdleDetectionChange(null);
      clearInterval(inputTimer);
      inputTimer = null;
    }
    if (resyncTimer !== null) clearInterval(resyncTimer);
    resyncTimer = null;
  };

  conn.onLink({
    authenticated: () => {
      startInputReports();
      startRunningResync();
      // What this device can run for a direct call.
      (speechEngines ??= startSpeechEngineReports((event) => conn.safeSend(event))).report();
    },
    stopped: stop,
  });
}
