// What the phone shows and plays for the call it holds (spec/07 § The call is a
// phone call): the foreground service and its notification, the call sounds, and
// the notification's buttons. All of it follows the store, which follows the
// host's record of the call, so the service's life is the call's.

import { formatCallCost, type LiveCallCost } from '@patch/wire/audio';
import { lineStatusText } from '@patch/wire/call-line';
import { callChatName } from './callStatus';
import { syncCallSoundLoop } from './callSounds';
import { devLog } from './devLog';
import { headsetChange, waitForCallOutputs } from './callOutputs';
import { ensurePermission } from './permissionGate';
import {
  onCallOutputs,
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
import { useChatStore } from '@patch/client';
import { outputsReady, useVoiceStore, type CallOutputs } from '../stores/voiceStore';

/** Unsubscribe for the service's events (buttons, Android's doing, the outputs), while it is up. */
let serviceEvents: (() => void) | null = null;

// The looping call sounds follow the call's state (spec/07 § Call sounds):
// connecting while a call is first placed, reconnecting while a dropped line
// redials (from the bundled file, so it plays with no signal). Each stops the
// moment its state ends. An agent's call rings natively, on the ringer (spec/15
// § Incoming call), not here.
// The call registers with Android on the press, before the host has told this
// phone of the call, and connecting starts once Android has said where the
// call's audio is: it plays there, and follows the call from then on.
useVoiceStore.subscribe((s) => {
  const placing = s.activeSession !== null && s.callPaused === null;
  const reconnecting = placing && s.callReconnectingSince !== null;
  syncCallSoundLoop(
    'connecting',
    outputsReady(s.callOutputs) &&
      ((s.callPlacing !== null && s.activeSession === null) ||
        (placing && !reconnecting && s.callPhase === 'connecting')),
  );
  syncCallSoundLoop('reconnecting', reconnecting);
  // The agent-working sound is the direct call's own (lib/directCall.ts), not read from here.
});

/** The cost as the notification prints it, or null while the host has not said one. */
function costText(cost: LiveCallCost | null): string | null {
  return cost === null ? null : formatCallCost(cost);
}

/** The service's view of the call on `chatId` as it stands. */
function serviceState(chatId: string): VoiceServiceState {
  const st = useVoiceStore.getState();
  const row = useChatStore.getState().chats[chatId];
  return {
    title: row === undefined ? null : deriveChatTitle(row),
    startedAt: st.activeSession?.startedAt ?? 0,
    mode: st.callMode,
    muted: st.callMuted,
    paused: st.callPaused !== null,
    cost: costText(st.callCost),
    line: lineStatusText({
      paused: st.callPaused !== null,
      held: st.callPaused === 'held',
      reconnecting: st.callReconnectingSince !== null,
      connecting: st.callPhase === 'connecting',
      switchedTo:
        st.callSwitchedTo === null
          ? null
          : callChatName(
              st.callSwitchedTo.chatId,
              useChatStore.getState().chats[st.callSwitchedTo.chatId],
            ),
    }),
  };
}

/**
 * Android's report of where the call's audio can go: kept for the strip, and a
 * headset leaving or arriving pauses or resumes the call (spec/07 § Pause).
 */
function onOutputs(next: CallOutputs): void {
  const store = useVoiceStore.getState();
  const change = headsetChange(store.callOutputs, next);
  if (next.current !== store.callOutputs?.current)
    devLog('call', 'output reported', { id: next.current });
  store.setCallOutputs(next);
  if (store.activeSession === null) return;
  if (change === 'left') pauseVoiceCall('headphones');
  else if (change === 'arrived' && store.callPaused === 'headphones') resumeVoiceCall();
}

/** The call's registration with Android, once it has been asked for. */
let opening: Promise<void> | null = null;

async function register(chatId: string): Promise<void> {
  serviceEvents?.();
  const offActions = onVoiceServiceAction(onServiceAction);
  const offOutputs = onCallOutputs(onOutputs);
  const mine = (): void => {
    offActions();
    offOutputs();
  };
  serviceEvents = mine;
  // The microphone service is refused without the permission, and this runs on the press.
  if (!(await ensurePermission('microphone'))) throw new Error('mic permission denied');
  // The call was refused or ended meanwhile, and the service released with it.
  if (serviceEvents !== mine) return;
  await startVoiceAudioService(chatId, serviceState(chatId));
}

/**
 * Register the call with Android on the press, so it is on its starting output
 * (a headset if connected, else the earpiece) and the connecting sound can play
 * there. A failure is raised by [holdCallService], which the call awaits.
 */
export function openCallService(chatId: string): void {
  opening ??= register(chatId);
  opening.catch(() => {});
}

/**
 * Bring the service up for the call (or keep it, for a redial or a resume), and
 * wait for Android to say where the call's audio is, so the microphone opens on
 * the output the call will keep (spec/07 § Call sounds).
 */
export async function holdCallService(chatId: string): Promise<void> {
  const fresh = opening === null;
  opening ??= register(chatId);
  await opening;
  if (!fresh) await updateVoiceAudioService(chatId, serviceState(chatId));
  if (useVoiceStore.getState().activeSession === null) {
    releaseService();
    return;
  }
  if (!outputsReady(useVoiceStore.getState().callOutputs)) await waitForCallOutputs();
}

// The notification carries the running cost, what the line is doing, the mode and
// mute, and names the chat: it is re-rendered when any of them changes.
let shown = '';
function renderService(): void {
  const st = useVoiceStore.getState();
  if (serviceEvents === null || st.activeSession === null) return;
  const state = serviceState(st.activeSession.chatId);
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
// ended it (the user, the agent, another device, a dead line, a direct call's own
// hang-up), or a call the host refused after the press registered it.
useVoiceStore.subscribe((st, prev) => {
  if (
    st.activeSession === null &&
    st.callPlacing === null &&
    (prev.activeSession !== null || prev.callPlacing !== null)
  )
    releaseService();
});

function releaseService(): void {
  serviceEvents?.();
  serviceEvents = null;
  opening = null;
  useVoiceStore.getState().setCallOutputs(null);
  shown = '';
  void stopVoiceAudioService().catch((e: Error) => console.error('call audio service:', e.message));
}

/**
 * The notification's buttons, and what Android does to the call, routed into
 * the same state the call bar drives so the two can never disagree.
 */
function onServiceAction(action: VoiceServiceAction): void {
  const store = useVoiceStore.getState();
  if (!store.activeSession) {
    // Hung up from the notification or a headset while the call is still being placed.
    if (store.callPlacing !== null && (action === 'stop' || action === 'pause')) endVoiceCall();
    return;
  }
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
    case 'pause':
      pauseVoiceCall('button');
      return;
    case 'hold':
      pauseVoiceCall('held');
      return;
    case 'unhold':
      if (store.callPaused === 'held') resumeVoiceCall();
      return;
    case 'telecom_failed':
      console.error('call registration:', 'Android would not register the call');
      return;
  }
}
