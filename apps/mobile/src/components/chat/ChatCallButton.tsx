import React from 'react';
import { Pressable } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Ear, Phone, Settings } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import { usePopover } from '../ui/Popover';
import { mySurfaceId } from '../../lib/callSurface';
import { startCall, startVoiceCall } from '../../lib/voiceCall';
import { callChatId, remoteCallsOf, useVoiceStore } from '../../stores/voiceStore';
import { space, useTheme } from '../../lib/theme';

/**
 * The chat's call control in its top bar (spec/07 § 2. Voice call, spec/15 § Chat detail). A tap
 * starts a call and a long press opens Call, Hands-free and Voice settings; while a call is live on
 * another chat a tap moves that call here. Gone while this phone's call is on this chat: the call
 * strip above has End.
 */
export function ChatCallButton({ chatId }: { chatId: string }): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const button = usePopover();
  const onCall = useVoiceStore((s) => callChatId(s) === chatId);
  const elsewhere = useVoiceStore(
    (s) =>
      !onCall &&
      ((s.activeSession !== null && s.callPaused === null) ||
        remoteCallsOf(s.calls, mySurfaceId()).some((r) => r.chatId !== chatId)),
  );
  if (onCall) return null;
  const label = elsewhere ? 'Switch the call here' : 'Call';
  return (
    <>
      <Pressable
        ref={button.ref}
        testID="chat-call"
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => void startCall(chatId)}
        onLongPress={() => {
          // Mid-call the button only moves the call: no menu to offer.
          if (elsewhere) return;
          button.open();
        }}
        style={{ padding: space.sm }}
      >
        <Phone size={20} color={colors.ink} />
      </Pressable>
      <AnchoredMenu
        of={button}
        onSelect={(id) => {
          if (id === 'call') void startCall(chatId);
          else if (id === 'hands-free') startVoiceCall(chatId, 'hands-free');
          else router.push('/settings/voice' as Href);
        }}
        items={[
          { id: 'call', label: 'Call', icon: Phone, testID: 'chat-call-menu-call' },
          {
            id: 'hands-free',
            label: 'Hands-free',
            icon: Ear,
            testID: 'chat-call-menu-hands-free',
          },
          {
            id: 'voice-settings',
            label: 'Voice settings',
            icon: Settings,
            testID: 'chat-call-menu-voice-settings',
          },
        ]}
      />
    </>
  );
}
