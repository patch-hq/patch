// What the phone shows and plays for the call it holds (spec/07 § The call is a
// phone call): the foreground service and its notification, the call sounds, and
// the notification's buttons. All of it follows the store, which follows the
// host's record of the call, so the service's life is the call's.

import { formatCallCost, type LiveCallCost } from '@patch/wire/audio';
import { lineStatusText } from '@patch/wire/call-line';
import { syncCallSoundLoop } from './callSounds';
import { waitForCallRoute } from './callRoute';
import {
  currentCallRoute,
  onVoiceServiceAction,
  startVoiceAudioService,
  stopVoiceAudioService,
  updateVoiceAudioService,
  type VoiceServiceAction,
  type VoiceServiceState,
} from './voiceAudioService';
import {
  endVoiceCall,
  pauseVoiceCall,
  resumeVoiceCall,
  setCallMode,
  setCallMuted,
} from './callControls';
import { deriveChatTitle } from './labels';
import { useChatStore } from '../stores/chatStore';
import { useVoiceStore, type CallRoute } from '../stores/voiceStore';

/** Unsubscribe for the notification-button listener, while the service is up. */
let serviceActions: (() => void) | null = null;
/**
 * The call was answered on its own for an agent (Answer automatically in
 * hands-free): it holds transient audio focus, so the playback it paused
 * resumes when it ends. Kept for the call's life, across a pause.
 */
let transientFocus = false;

export function setTransientFocus(on: boolean): void {
  transientFocus = on;
}

// The looping call sounds follow the call's state (spec/07 § Call sounds):
// connecting while a call is first placed, reconnecting while a dropped line
// redials (from the bundled file, so it plays with no signal), and the agent
// ringing while an incoming call waits. Each stops the moment its state ends.
// It starts on the press, before the host has told this phone of the call.
// Connecting also runs until Android has said where the call's audio is, so the
// line is not ready (and the cue not played) before the route it will use.
useVoiceStore.subscribe((s) => {
  const placing = s.activeSession !== null && s.callPaused === null;
  const reconnecting = placing && s.callReconnectingSince !== null;
  syncCallSoundLoop(
    'connecting',
    (s.callPlacing && s.activeSession === null) ||
      (placing && !reconnecting && (s.callPhase === 'connecting' || s.callRoute === null)),
  );
  syncCallSoundLoop('reconnecting', reconnecting);
  // A direct call's agent at work (spec/07 § Direct calls).
  syncCallSoundLoop(
    'agent-working',
    placing &&
      (s.callDirect?.status.workingSince ?? null) !== null &&
      s.callDirect?.status.line !== 'speaking',
  );
  // An agent's call rings over a paused call (spec/07 § Pause), never over a live one.
  syncCallSoundLoop(
    'agent-calling',
    s.incomingCall !== null && (s.activeSession === null || s.callPaused !== null),
  );
});

/** The cost as the notification prints it, or null while the host has not said one. */
function costText(cost: LiveCallCost | null): string | null {
  return cost === null ? null : formatCallCost(cost);
}

/** The service's view of the call as it stands. */
function serviceState(): VoiceServiceState {
  const st = useVoiceStore.getState();
  const row =
    st.activeSession === null ? undefined : useChatStore.getState().chats[st.activeSession.chatId];
  return {
    title: row === undefined ? null : deriveChatTitle(row),
    startedAt: st.activeSession?.startedAt ?? 0,
    mode: st.callMode,
    muted: st.callMuted,
    paused: st.callPaused !== null,
    transientFocus,
    cost: costText(st.callCost),
    line: lineStatusText({
      paused: st.callPaused !== null,
      held: st.callPaused === 'held',
      reconnecting: st.callReconnectingSince !== null,
      connecting: st.callPhase === 'connecting',
    }),
  };
}

/** The route may have been reported before the listener was attached: ask the service once. */
async function syncRouteFromService(): Promise<void> {
  const route = await currentCallRoute();
  if (route !== null) useVoiceStore.getState().setCallRoute(route);
}

/**
 * Bring the service up for the call (or keep it, for a redial or a resume), take
 * its buttons, and wait for Android to say where the call's audio is, so the
 * microphone opens on the route the call will keep (spec/07 § Call sounds).
 */
export async function holdCallService(chatId: string): Promise<void> {
  await (serviceActions === null
    ? startVoiceAudioService(chatId, serviceState())
    : updateVoiceAudioService(chatId, serviceState()));
  serviceActions?.();
  serviceActions = onVoiceServiceAction(onServiceAction);
  if (useVoiceStore.getState().activeSession === null) {
    releaseService();
    return;
  }
  await syncRouteFromService();
  if (useVoiceStore.getState().callRoute === null) await waitForCallRoute();
}

// The notification carries the running cost, what the line is doing, the mode and
// mute, and names the chat: it is re-rendered when any of them changes.
let shown = '';
function renderService(): void {
  const st = useVoiceStore.getState();
  if (serviceActions === null || st.activeSession === null) return;
  const state = serviceState();
  const key = JSON.stringify([st.activeSession.chatId, state]);
  if (key === shown) return;
  shown = key;
  void updateVoiceAudioService(st.activeSession.chatId, state).catch((e: Error) =>
    console.error('call notification:', e.message),
  );
}
useVoiceStore.subscribe(renderService);
useChatStore.subscribe(renderService);

// The service goes the moment the call is gone from the store, whichever path
// ended it (the user, the agent, another device, a dead line, a direct call's own hang-up).
useVoiceStore.subscribe((st, prev) => {
  if (st.activeSession === null && prev.activeSession !== null) releaseService();
});

function releaseService(): void {
  serviceActions?.();
  serviceActions = null;
  transientFocus = false;
  shown = '';
  void stopVoiceAudioService().catch((e: Error) => console.error('call audio service:', e.message));
}

/**
 * The notification's buttons, and the headphones coming and going, routed into
 * the same state the call bar drives so the two can never disagree.
 */
function onServiceAction(action: VoiceServiceAction): void {
  const store = useVoiceStore.getState();
  if (!store.activeSession) return;
  switch (action) {
    case 'stop':
      endVoiceCall();
      return;
    case 'mute':
      setCallMuted(!store.callMuted);
      return;
    case 'mode':
      setCallMode(store.callMode === 'hands-free' ? 'call' : 'hands-free');
      return;
    case 'resume':
      resumeVoiceCall();
      return;
    case 'headset_removed':
      pauseVoiceCall('headphones');
      return;
    case 'headset_added':
      if (store.callPaused === 'headphones') resumeVoiceCall();
      return;
    case 'hold':
      pauseVoiceCall('held');
      return;
    case 'unhold':
      if (store.callPaused === 'held') resumeVoiceCall();
      return;
    case 'route:earpiece':
    case 'route:speaker':
    case 'route:headset':
      store.setCallRoute(action.slice('route:'.length) as CallRoute);
      return;
    case 'telecom_failed':
      console.error('call registration:', 'Android would not register the call');
      return;
  }
}
