import React from 'react';
import { Pressable, type ViewInstance } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Ear, Phone, Settings } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import type { Anchor } from '../../lib/popoverPlace';
import { mySurfaceId } from '../../lib/callSurface';
import { endVoiceCall, startCall, startVoiceCall } from '../../lib/voiceCall';
import { remoteCallsOf, useVoiceStore } from '../../stores/voiceStore';
import { radii, space, useTheme } from '../../lib/theme';

/**
 * The chat's call control in its top bar (spec/07 § 2. Voice call, spec/15 § Chat detail): lit
 * while a call is on this chat, where a tap ends it; while a call is live on another chat a tap
 * moves that call here; otherwise a tap starts one and a long press opens Call, Hands-free and
 * Voice settings.
 */
export function ChatCallButton({ chatId }: { chatId: string }): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const ref = React.useRef<ViewInstance>(null);
  const [menu, setMenu] = React.useState<Anchor | null>(null);
  const onCall = useVoiceStore((s) => s.activeSession?.chatId === chatId);
  const elsewhere = useVoiceStore(
    (s) =>
      !onCall &&
      ((s.activeSession !== null && s.callPaused === null) ||
        remoteCallsOf(s.calls, mySurfaceId()).some((r) => r.chatId !== chatId)),
  );
  const label = onCall ? 'End call' : elsewhere ? 'Switch the call here' : 'Call';
  return (
    <>
      <Pressable
        ref={ref}
        testID="chat-call"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: onCall }}
        onPress={() => (onCall ? endVoiceCall() : void startCall(chatId))}
        onLongPress={() => {
          // Mid-call the button only ends or moves the call: no menu to offer.
          if (onCall || elsewhere) return;
          ref.current?.measureInWindow((x, y, width, height) => setMenu({ x, y, width, height }));
        }}
        style={{
          padding: space.sm,
          borderRadius: radii.pill,
          backgroundColor: onCall ? colors.leaf : 'transparent',
        }}
      >
        <Phone size={20} color={onCall ? colors.paper : colors.ink} />
      </Pressable>
      {menu !== null ? (
        <AnchoredMenu
          visible
          anchorTo={menu}
          onDismiss={() => setMenu(null)}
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
      ) : null}
    </>
  );
}
