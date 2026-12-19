// Call-in-progress-elsewhere pill (spec/07 § A call can move between devices).
// While another surface holds a call and this phone has none, it says so and
// offers to take the call over: the host ends it there and opens it here.

import React from 'react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { Pressable, Text, View } from 'react-native';
import { Phone } from 'lucide-react-native';
import { remoteCallsOf, useVoiceStore } from '../stores/voiceStore';
import { useChatStore } from '../stores/chatStore';
import { useChatLookup } from '../lib/chatLookup';
import type { CallRecord } from '@patch/wire/call-model';
import { endRemoteCall, switchCallHere } from '../lib/voiceCall';
import { mySurfaceId } from '../lib/callSurface';
import { callChatName } from '../lib/callStatus';
import { fonts, radii, space, textMin, useTheme } from '../lib/theme';

const DEVICE_LABEL: Record<string, string> = {
  mobile: 'another phone',
  web: 'your browser',
  desktop: 'your computer',
};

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
  const colors = useTheme();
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
  const label = `${callStateLabel(remote)} on ${DEVICE_LABEL[remote.surfaceKind ?? ''] ?? 'another device'}${name === null ? '' : ` · ${name}`}`;
  return (
    <View
      testID="remote-call-pill"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        alignSelf: 'center',
        borderRadius: radii.pill,
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.leaf,
        paddingLeft: space.md,
        paddingVertical: space.xs,
      }}
    >
      <Phone size={14} color={colors.ink} />
      <Text
        style={{ color: colors.ink, fontFamily: fonts.body, fontSize: textMin }}
        numberOfLines={1}
      >
        {label}
      </Text>
      <Pressable
        testID="remote-call-switch"
        accessibilityRole="button"
        accessibilityLabel="Switch the call to this phone"
        onPress={() => switchCallHere(remote.callId)}
        style={{ paddingHorizontal: space.md, paddingVertical: space.xs }}
      >
        <Text style={{ color: colors.leaf, fontFamily: fonts.bodyBold, fontSize: textMin }}>
          Switch here
        </Text>
      </Pressable>
      <Pressable
        testID="remote-call-end"
        accessibilityRole="button"
        accessibilityLabel="End the call on the other device"
        onPress={() => endRemoteCall(remote.callId)}
        style={{ paddingRight: space.md, paddingVertical: space.xs }}
      >
        <Text style={{ color: colors.ink, fontFamily: fonts.bodyBold, fontSize: textMin }}>
          End call
        </Text>
      </Pressable>
    </View>
  );
}
