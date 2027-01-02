// Settings → Updates: each host, the version it runs and what its update is doing. An update a call
// holds back says which device the call is on, with the button that ends it.

import React from 'react';
import { describeStuckUpdate } from '@patch/wire';
import { lineUp, theSurface, type CallRecord } from '@patch/wire/call-model';
import { useChatRowsOf, useLinkDown, usePresenceStore, type HostPresence } from '@patch/client';
import { mySurfaceId } from '../../lib/callSurface';
import { endRemoteCall, endVoiceCall } from '../../lib/callControls';
import { useVoiceStore } from '../../stores/voiceStore';
import { Row } from '../ui/Row';
import { sortedHosts } from './hostText';
import { RowValue, SettingsButton } from './ui';

function hostStatus(h: HostPresence, linkDown: boolean): string {
  if (linkDown) return 'Not checked while offline';
  if (!h.online) return 'Offline';
  const stuck = h.host ? describeStuckUpdate(h.host) : undefined;
  if (stuck) return stuck;
  if (h.host?.updateRefused) return h.host.updateRefused;
  if (h.host?.updateWaitingForCalls) return 'Update waits for the call to end';
  if (h.host?.updatePending) return 'Update on its way';
  return h.host?.updateAvailable ? 'Update available' : 'Up to date';
}

/** The call keeping `h` from updating: one with its line up, on a chat that host runs. */
function useHoldingCall(h: HostPresence, linkDown: boolean): CallRecord | undefined {
  const { calls } = useVoiceStore((s) => s.calls);
  const open = Object.values(calls).filter(lineUp);
  const rows = useChatRowsOf(open.map((r) => r.chatId));
  if (linkDown || !h.online || h.host?.updateWaitingForCalls !== true) return undefined;
  return open.find((_, i) => rows[i]?.hostId === h.hostId);
}

function HostRow({
  host: h,
  name,
  linkDown,
}: {
  host: HostPresence;
  name: string;
  linkDown: boolean;
}): React.ReactElement {
  const call = useHoldingCall(h, linkDown);
  const mine = call?.surfaceId === mySurfaceId();
  return (
    <Row
      title={name}
      subtitle={
        call === undefined
          ? hostStatus(h, linkDown)
          : `Waiting for the call on ${mine ? 'this phone' : theSurface(call.surfaceKind)}`
      }
      testID={`version-host-${h.hostId}`}
      right={
        call !== undefined ? (
          <SettingsButton
            testID={`version-host-${h.hostId}-end-call`}
            label="End call"
            variant="end"
            onPress={() => (mine ? endVoiceCall() : endRemoteCall(call.callId))}
          />
        ) : h.host ? (
          <RowValue>{h.host.hostVersion}</RowValue>
        ) : null
      }
    />
  );
}

export function UpdatesHosts(): React.ReactElement {
  const hosts = usePresenceStore((s) => s.hosts);
  const linkDown = useLinkDown();
  return (
    <>
      {sortedHosts(hosts).map(({ host, name }) => (
        <HostRow key={host.hostId} host={host} name={name} linkDown={linkDown} />
      ))}
    </>
  );
}
