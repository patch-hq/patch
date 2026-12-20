// The screen's line to the rest of Patch (spec/16 § Screens). A screen is a
// device with its own token, and the same account data layer the app uses runs
// on it: the chat list and transcripts over the account socket, calls and
// dictation through the voice controller. This module wires that layer to the
// screen's token and starts it; the display page draws from the stores.

import { resumeOutbox } from '../lib/outbox.js';
import '../clientPlatform.js';
import { setActiveWs } from '../api/ws.js';
import { createWebConnection } from '../connection/index.js';
import { useCredentialStorageKey } from '../lib/credential.js';
import { warmCallSounds } from '../lib/callSound.js';
import { loadChatIndex } from '../lib/chatIndex.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { type ErrorTitle, errorCopy } from '@patch/wire';

/** Start the account socket and load what the screen lists. Failures go to the uiStore's error list, which the page shows. */
export function startSession(tokenKey: string): void {
  useCredentialStorageKey(tokenKey);
  const report = (title: ErrorTitle) => (e: Error) =>
    useUiStore.getState().pushError(title, { detail: e });
  const ws = createWebConnection();
  setActiveWs(ws);
  ws.connect();
  resumeOutbox().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.failed('send'), { detail: e }),
  );
  // Render the call sounds now, so the first call button has one ready to start (as the app does).
  warmCallSounds().catch((e: Error) => console.error('call sounds warm-up:', e.message));
  void loadChatIndex().catch(report(errorCopy.title('loadChatsFailed')));
  void usePreferencesStore
    .getState()
    .load()
    .catch(report(errorCopy.title('loadSettingsFailed')));
}
