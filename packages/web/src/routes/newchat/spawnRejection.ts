import { STEP_LABEL, type HumanError } from '@patch/wire';
import { openRef } from '../../lib/open.js';
import { useChatStore } from '../../stores/chatStore.js';
import type { PushErrorOptions } from '../../stores/uiStore.js';

// Error codes that indicate the host rejected a spawn before a real chat was
// created. These can arrive over WS after a 202 HTTP response when the host
// was too slow to respond within the server's 5-second synchronous-error window.
const SPAWN_REJECTION_CODES = new Set([
  'no_model_catalogue',
  'chat_not_found',
  'account_not_found',
]);

/** A host's refusal to spawn, as it arrived — code and its own wording. */
interface SpawnRejection {
  code: string;
  message: string;
}

/** A coded failure as a toast: the raw code + message as detail, the next step as its action. */
export function humanToast(human: HumanError): PushErrorOptions {
  return {
    detail: human.detail,
    ...(human.step === 'settings'
      ? {
          action: {
            label: STEP_LABEL.settings,
            run: () => openRef({ kind: 'settings', page: 'hosts' }),
          },
        }
      : {}),
  };
}

/** A coded failure as the draft's kept failure note. */
export function failureOf(human: HumanError): { sentence: string; detail?: string } {
  return { sentence: human.title.text, ...(human.detail ? { detail: human.detail } : {}) };
}

/**
 * A spawn rejection for `chatId` that has ALREADY landed in the store, checked
 * synchronously: a spawn known to be doomed never flashes the message or the
 * open into view, even for a frame.
 */
export function findSpawnRejection(chatId: string): SpawnRejection | null {
  const timeline = useChatStore.getState().timelines[chatId];
  if (!timeline) return null;
  const err = timeline.find(
    (e) => e.kind === 'error' && SPAWN_REJECTION_CODES.has(e.errorCode ?? ''),
  );
  return err ? { code: err.errorCode ?? '', message: err.content ?? '' } : null;
}

/**
 * Watch for a LATE spawn rejection: one that lands only after the chat is
 * already showing, because the host took longer than the server's synchronous
 * error window to refuse it. Resolves null once the spawn is confirmed
 * (chat.spawned sets hostId) or the window expires with no error.
 *
 * The code and message stay apart so the surface humanises off the code and
 * keeps the host's own wording as the detail (`@patch/wire` error-copy). It runs
 * only AFTER the chat is showing: blocking the open on it left a blank frame.
 */
export function waitForSpawnRejection(
  chatId: string,
  timeoutMs = 800,
): Promise<SpawnRejection | null> {
  return new Promise((resolve) => {
    function checkState(): boolean {
      const { chats, timelines } = useChatStore.getState();
      const timeline = timelines[chatId];
      if (timeline) {
        const err = timeline.find(
          (e) => e.kind === 'error' && SPAWN_REJECTION_CODES.has(e.errorCode ?? ''),
        );
        if (err) {
          resolve({ code: err.errorCode ?? '', message: err.content ?? '' });
          return true;
        }
      }
      // chat.spawned sets hostId from '' to a real value.
      if (chats[chatId]?.hostId) {
        resolve(null);
        return true;
      }
      return false;
    }

    // Check immediately — the event may have already been processed.
    if (checkState()) return;

    const t = setTimeout(() => {
      unsub();
      resolve(null);
    }, timeoutMs);
    const unsub = useChatStore.subscribe(() => {
      if (checkState()) {
        clearTimeout(t);
        unsub();
      }
    });
  });
}
