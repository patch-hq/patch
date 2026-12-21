// Call-in-progress-elsewhere pill (spec/07 § A call can move between devices).
// While another surface holds a call and this phone has none, it says so and
// offers to take the call over: the host ends it there and opens it here.

import React from 'react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { Phone } from 'lucide-react-native';
import { theSurface } from '@patch/wire/call-model';
import { remoteCallsOf, useVoiceStore } from '../stores/voiceStore';
import { useChatStore } from '@patch/client';
import { useChatLookup } from '../lib/chatLookup';
import type { CallRecord } from '@patch/wire/call-model';
import { endRemoteCall, switchCallHere } from '../lib/voiceCall';
import { mySurfaceId } from '../lib/callSurface';
import { callChatName } from '../lib/callStatus';
import { Banner } from './ui/Banner';

/** What the pill says of the call: a paused call or one whose line is lost is not simply live. */
export function callStateLabel(r: Pick<CallRecord, 'state'>): string {
  if (r.state === 'paused') return 'Call paused';
  if (r.state === 'lost') return 'Call lost contact';
  return 'Call';
}

export function RemoteCallPill(): React.ReactElement | null {
  const own = useVoiceStore((s) => s.activeSession);
  const calls = useVoiceStore((s) => s.calls);
  const remote = remoteCallsOf(calls, mySurfaceId())[0] ?? null;
  if (own || !remote) return null;
  return <RemoteCall remote={remote} />;
}

/** The pill for one call; its chat is looked up when the roster leaves it out (archived, hidden, snoozed). */
function RemoteCall({ remote }: { remote: CallRecord }): React.ReactElement {
  const row = useChatStore((s) => s.chats[remote.chatId]);
  const lookup = useChatLookup(remote.chatId);
  const failed = lookup.phase === 'failed' ? lookup.message : null;
  React.useEffect(() => {
    if (failed !== null)
      console.error(`call pill: could not look up chat ${remote.chatId}: ${failed}`);
  }, [failed, remote.chatId]);
  const name =
    row === undefined && remote.chatId !== SPECIAL_THREAD_IDS.manager
      ? null
      : callChatName(remote.chatId, row);
  const label = `${callStateLabel(remote)} on ${theSurface(remote.surfaceKind)}${name === null ? '' : ` · ${name}`}`;
  return (
    <Banner
      testID="remote-call-pill"
      tone="muted"
      icon={Phone}
      lines={[label]}
      actions={[
        {
          label: 'Switch here',
          testID: 'remote-call-switch',
          onPress: () => switchCallHere(remote.callId),
        },
        {
          label: 'End call',
          testID: 'remote-call-end',
          onPress: () => endRemoteCall(remote.callId),
        },
      ]}
    />
  );
}
