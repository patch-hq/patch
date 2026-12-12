// Foreground-only incoming-call surface used during dev or when CallKeep
// is unavailable on the JS side (e.g. before initCallKeep resolves). The
// production path is the native ConnectionService UI driven by CallKeep.
// This sheet is mounted at the root layout and only renders when the
// voice store has an `incomingCall` AND no active session.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { PhoneIncoming, PhoneOff } from 'lucide-react-native';
import { useVoiceStore } from '../stores/voiceStore';
import { useChatStore } from '../stores/chatStore';
import { callSurface } from '../lib/callSurface';
import { callChatName } from '../lib/callStatus';
import { startVoiceCall } from '../lib/voiceCall';
import { fixed, fonts, radii, space, useTheme } from '../lib/theme';

/**
 * Above every other overlay, the error toasts included: on Android a view with
 * a higher elevation draws over one mounted after it, so mount order alone does
 * not keep the Accept and Decline buttons uncovered.
 */
export const INCOMING_CALL_ELEVATION = 24;

export function IncomingCallSheet(): React.ReactElement | null {
  const colors = useTheme();
  const incoming = useVoiceStore((s) => s.incomingCall);
  // A paused call is not live: an agent's call rings over it (spec/07 § Pause).
  const active = useVoiceStore((s) => s.activeSession !== null && s.callPaused === null);
  const row = useChatStore((s) => (incoming ? s.chats[incoming.chatId] : undefined));
  // A call answered on its own never rings (spec/07 § Agent-initiated voice).
  if (!incoming || active || incoming.autoAnswer === true) return null;

  const accept = (): void => {
    startVoiceCall(incoming.chatId, 'call', {
      answers: incoming.callId,
      ...(incoming.message !== undefined ? { callReason: incoming.message } : {}),
    });
  };
  const decline = (): void => callSurface.decline(incoming.callId);

  return (
    <View
      testID="incoming-call"
      style={{
        position: 'absolute',
        zIndex: INCOMING_CALL_ELEVATION,
        elevation: INCOMING_CALL_ELEVATION,
        top: 32,
        left: space.lg,
        right: space.lg,
        backgroundColor: colors.shade,
        borderRadius: radii.lg,
        padding: space.lg,
        flexDirection: 'row',
        alignItems: 'center',
      }}
    >
      <PhoneIncoming size={28} color={fixed.onShade} />
      <View style={{ flex: 1, marginLeft: space.md }}>
        <Text
          testID="incoming-call-title"
          style={{ color: fixed.onShade, fontFamily: fonts.bodyBold }}
          numberOfLines={1}
        >
          {callChatName(incoming.chatId, row)} is calling
        </Text>
        {incoming.message ? (
          <Text style={{ color: fixed.onShade2, marginTop: 2 }} numberOfLines={2}>
            {incoming.message}
          </Text>
        ) : null}
      </View>
      <Pressable
        onPress={accept}
        style={{
          backgroundColor: colors.leaf,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderRadius: radii.md,
          marginRight: space.sm,
        }}
        accessibilityLabel="Accept call"
      >
        <Text style={{ color: colors.onAccent, fontFamily: fonts.bodyMedium }}>Accept</Text>
      </Pressable>
      <Pressable
        onPress={decline}
        style={{
          backgroundColor: colors.red,
          paddingHorizontal: space.md,
          paddingVertical: space.sm,
          borderRadius: radii.md,
        }}
        accessibilityLabel="Decline call"
      >
        <PhoneOff size={16} color={colors.onAccent} />
      </Pressable>
    </View>
  );
}
