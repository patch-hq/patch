import { deriveBadge } from '@patch/wire';
// What the window shows about Patch outside the page itself: the browser tab
// (title and favicon) and, on the desktop app, the menu-bar (tray) icon.
//
// - A call (spec/07 § A call keeps going in the background): while a call is
//   live on this window, the tab says so in its title and favicon, and the
//   desktop's menu bar says so with End beside it, so a call is never running
//   in a hidden window or a background tab with nothing showing it.
// - An agent working: the favicon and the tray go orange. The chat list and
//   chat header already show it through the working StatusBadge; this reuses
//   the same definition (`deriveBadge === 'working'`) so the three never
//   disagree.
//
// A call outranks working: it is what holds the microphone.

import { useEffect } from 'react';
import { useChatStore } from '../stores/chatStore.js';
import { useVoiceStore, type VoiceCallState } from '../stores/voiceStore.js';
import { deriveChatTitle } from './chatTitle.js';
import { endVoiceCall } from './voiceController.js';

const FAVICON_IDLE = '/app/favicon.svg';
const FAVICON_WORKING = '/app/favicon-working.svg';
const FAVICON_CALL = '/app/favicon-call.svg';

/** The call as the menu bar shows it: what the line is doing, and the chat it is on. */
export interface TrayCall {
  label: string;
  chat: string;
}

interface TrayBridge {
  setAgentWorking?: (working: boolean) => void;
  setCall?: (call: TrayCall | null) => void;
  onEndCall?: (cb: () => void) => () => void;
}

function bridge(): TrayBridge | undefined {
  return (window as unknown as { patch?: TrayBridge }).patch;
}

/** The call's state in two words, for the tab title and the menu bar; null with no call. */
export function callIndicatorLabel(
  call: Pick<VoiceCallState, 'paused' | 'reconnecting' | 'phase' | 'mode'> | null,
): string | null {
  if (call === null) return null;
  if (call.paused != null) return 'Call paused';
  if (call.reconnecting) return 'Lost contact';
  if (call.phase === 'connecting') return 'Connecting';
  if (call.mode === 'hands-free') return 'Hands-free';
  return 'On call';
}

/** The label of the call live on this window, or null. */
export function useCallIndicatorLabel(): string | null {
  return useVoiceStore((s) => callIndicatorLabel(s.call));
}

/** True while any non-archived chat's badge is `working`. */
export function useAnyAgentWorking(): boolean {
  return useChatStore((s) =>
    Object.values(s.chats).some((c) => c.status !== 'archived' && deriveBadge(c) === 'working'),
  );
}

export function setFavicon(state: 'idle' | 'working' | 'call'): void {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) throw new Error('favicon <link rel="icon"> missing from index.html');
  link.href =
    state === 'call' ? FAVICON_CALL : state === 'working' ? FAVICON_WORKING : FAVICON_IDLE;
}

/**
 * Mount once in the app shell: mirrors working and the call onto the favicon
 * and the tray, and lets the tray's End hang up the call this window holds.
 */
export function useStatusIndicators(): void {
  const working = useAnyAgentWorking();
  const label = useCallIndicatorLabel();
  const chatId = useVoiceStore((s) => s.call?.chatId ?? null);
  const chatName = useChatStore((s) => (chatId === null ? null : (s.chats[chatId]?.name ?? null)));
  const onCall = label !== null;

  useEffect(() => {
    setFavicon(onCall ? 'call' : working ? 'working' : 'idle');
  }, [onCall, working]);

  useEffect(() => {
    bridge()?.setAgentWorking?.(working);
  }, [working]);

  useEffect(() => {
    bridge()?.setCall?.(label === null ? null : { label, chat: deriveChatTitle(chatName) });
  }, [label, chatName]);

  useEffect(() => bridge()?.onEndCall?.(() => endVoiceCall()), []);
}
