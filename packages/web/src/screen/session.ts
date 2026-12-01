// The screen's line to the rest of Patch (spec/16 § Screens). A screen is a
// device with its own token, and the same account data layer the app uses runs
// on it: the chat list and transcripts over the account socket, calls and
// dictation through the voice controller. This module wires that layer to the
// screen's token and starts it; the display page draws from the stores.

import { PatchWs, defaultWsUrl, setActiveWs } from '../api/ws.js';
import { useCredentialStorageKey } from '../lib/credential.js';
import { warmCallSounds } from '../lib/callSound.js';
import { warmCallSounds } from '../lib/callSound.js';
import { loadChatIndex } from '../lib/chatIndex.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';

/** Start the account socket and load what the screen lists. Failures go to the uiStore's error list, which the page shows. */
export function startSession(tokenKey: string): void {
  useCredentialStorageKey(tokenKey);
  const report = (what: string) => (e: Error) =>
    useUiStore.getState().pushError(`${what}: ${e.message}`);
  const ws = new PatchWs(defaultWsUrl());
  setActiveWs(ws);
  ws.connect();
  // Render the call sounds now, so the first call button has one ready to start (as the app does).
  warmCallSounds().catch(report('Call sounds could not be warmed'));
  void loadChatIndex().catch(report('Could not load chats'));
  void usePreferencesStore.getState().load().catch(report('Could not load settings'));
}
