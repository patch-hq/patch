// The display page inside the Patch app's WebView (a tablet used as a screen,
// spec/16 § Screens): the call this page holds is told to the app, which shows
// it in the call notification (status, timer, End) and keeps the microphone's
// foreground service up for it, so a call on a screen is never running with
// nothing on the device showing it. The notification's buttons come back here.
// In a browser there is no app, and nothing is sent.

import {
  SCREEN_CALL_ACTIONS,
  SCREEN_CALL_GLOBAL,
  SCREEN_CALL_KEY_GLOBAL,
  SCREEN_FOOT_GLOBAL,
  type ScreenCall,
  type ScreenCallAction,
  type ScreenCallReport,
  type ScreenFootReport,
} from '@patch/wire/screen-call';
import { formatCallCost } from '@patch/wire/audio';
import { lineStatusText } from '@patch/wire/call-line';
import { useChatStore } from '@patch/client';
import { useVoiceStore, type VoiceCallState } from '../stores/voiceStore.js';
import { deriveChatTitle } from '../lib/chatTitle.js';
import {
  endVoiceCall,
  pauseVoiceCall,
  resumeVoiceCall,
  setCallMode,
  toggleCallMute,
} from '../lib/voiceController.js';

interface AppWebView {
  postMessage(message: string): void;
}

declare global {
  interface Window {
    ReactNativeWebView?: AppWebView;
    [SCREEN_CALL_GLOBAL]?: (action: string) => void;
    [SCREEN_CALL_KEY_GLOBAL]?: string;
    [SCREEN_FOOT_GLOBAL]?: boolean;
  }
}

/** Tells the app the colour at the foot of the page, once `reportCallToApp` has found one that asks. */
let sendFoot: ((color: string | null) => void) | null = null;
let footIs: string | null = null;

/** The colour the app draws behind the system's navigation bar; null for the display's own. */
export function reportFootToApp(color: string | null): void {
  if (color === footIs) return;
  footIs = color;
  sendFoot?.(color);
}

/** The call as the app's notification shows it. */
export function screenCallOf(
  call: VoiceCallState | null,
  chatName: string | null,
  sessionId: string | null,
): ScreenCall | null {
  if (call === null) return null;
  return {
    chatId: call.chatId,
    title: deriveChatTitle(chatName),
    startedAt: call.startedAt,
    mode: call.mode,
    muted: call.muted,
    paused: call.paused !== null,
    cost: call.cost === null ? null : formatCallCost(call.cost),
    line: lineStatusText({
      paused: call.paused !== null,
      reconnecting: call.reconnecting,
      connecting: call.phase === 'connecting',
    }),
    sessionId,
  };
}

/** A press on the notification, done on the call as the page's own buttons do it. */
export function onAppCallAction(action: ScreenCallAction): void {
  const call = useVoiceStore.getState().call;
  if (call === null) return;
  switch (action) {
    case 'stop':
      endVoiceCall();
      return;
    case 'mute':
      toggleCallMute();
      return;
    case 'mode':
      setCallMode(call.mode === 'hands-free' ? 'call' : 'hands-free');
      return;
    case 'resume':
      void resumeVoiceCall();
      return;
    case 'pause':
      pauseVoiceCall();
      return;
  }
}

/**
 * Inside the app, report the page's call whenever what the notification shows
 * changes, and take the notification's presses. Returns a stop; a no-op in a
 * browser.
 */
export function reportCallToApp(
  webView: AppWebView | undefined = window.ReactNativeWebView,
): () => void {
  if (webView === undefined) return () => {};
  // Held here and taken off the window, so the key is nowhere a page shown on this screen could find it.
  const key = window[SCREEN_CALL_KEY_GLOBAL];
  delete window[SCREEN_CALL_KEY_GLOBAL];
  if (key !== undefined && window[SCREEN_FOOT_GLOBAL]) {
    sendFoot = (color) => {
      const message: ScreenFootReport = { type: 'patch.screen.foot', key, color };
      webView.postMessage(JSON.stringify(message));
    };
    if (footIs !== null) sendFoot(footIs);
  }
  let last = '';
  const report = (): void => {
    const voice = useVoiceStore.getState();
    const chatId = voice.call?.chatId ?? null;
    const name = chatId === null ? null : (useChatStore.getState().chats[chatId]?.name ?? null);
    const message: ScreenCallReport = {
      type: 'patch.screen.call',
      ...(key === undefined ? {} : { key }),
      call: screenCallOf(voice.call, name, voice.session?.sessionId ?? null),
    };
    const json = JSON.stringify(message);
    if (json === last) return;
    last = json;
    webView.postMessage(json);
  };
  window[SCREEN_CALL_GLOBAL] = (action: string) => {
    if (!(SCREEN_CALL_ACTIONS as readonly string[]).includes(action)) {
      throw new Error(`unknown call action from the app: ${action}`);
    }
    onAppCallAction(action as ScreenCallAction);
  };
  const unVoice = useVoiceStore.subscribe(report);
  const unChats = useChatStore.subscribe(report);
  report();
  return () => {
    unVoice();
    unChats();
    sendFoot = null;
    delete window[SCREEN_CALL_GLOBAL];
  };
}
