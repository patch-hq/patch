import React from 'react';
import { AgentMessageCard, useChatName } from '../../AgentMessageCard';
import type { AgentReturn, ChatSend } from '@patch/wire';
import { Pressable, Text, View } from 'react-native';
import { space, textMin, useTheme } from '../../../lib/theme';

export function AgentReturnItem({ agentReturn }: { agentReturn: AgentReturn }): React.ReactElement {
  const colors = useTheme();
  const [open, setOpen] = React.useState(false);
  return (
    <View testID="agent-return" style={{ marginBottom: space.sm }}>
      <Pressable
        testID="agent-return-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
      >
        <Text style={{ fontSize: textMin, color: colors.ink3 }}>
          {`Agent returned: ${agentReturn.title}`}
        </Text>
      </Pressable>
      {open ? (
        <Text testID="agent-return-body" style={{ fontSize: textMin, color: colors.ink2 }}>
          {agentReturn.reply}
        </Text>
      ) : null}
    </View>
  );
}

/** A `patch_send_to` this chat made: "Sent to <chat>" with the message. */
export function SentToCard({
  chatId,
  message,
  failed,
  extraTargets,
}: {
  chatId: string;
  message: string;
  failed: boolean;
  extraTargets?: { chatId: string; failed: boolean }[];
}): React.ReactElement {
  const name = useChatName(chatId);
  return (
    <AgentMessageCard
      direction="sent"
      name={name}
      chatId={chatId}
      text={message}
      {...(failed ? { status: 'Not sent' } : {})}
      {...(extraTargets ? { extraTargets } : {})}
    />
  );
}

/** Another chat's `patch_send_to` that landed here, tagged with its sender. */
export function FromChatCard({ send }: { send: ChatSend }): React.ReactElement {
  const name = useChatName(send.chatId, send.title);
  return <AgentMessageCard direction="from" name={name} chatId={send.chatId} text={send.message} />;
}
