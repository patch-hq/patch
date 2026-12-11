import React from 'react';
import { TextInput, View } from 'react-native';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { permissionDeliveryTracker } from '../../../lib/permissionDeliveryTracker';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';

type Decision = 'approve' | 'approve_with_session_allow' | 'deny';

/** Answer the card locally rather than wait for the host's echo, or the options stay tappable over the round trip. */
function respond(chatId: string, requestId: string, decision: Decision, reason?: string): void {
  const approve = decision !== 'deny';
  permissionDeliveryTracker.send({
    type: 'chat.permission_response',
    chatId,
    requestId,
    approve,
    decision,
    ...(reason ? { reason } : {}),
  });
  useChatStore.getState().resolvePermission(chatId, requestId, approve ? 'approve' : 'deny');
}

/** The Yes / session-allow / No rows of a pending permission card; No opens a reason box. */
export function PermissionOptions({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.JSX.Element {
  const colors = useTheme();
  const [denying, setDenying] = React.useState(false);
  const [denyReason, setDenyReason] = React.useState('');
  const requestId = entry.requestId;
  // Under bypass every call is already allowed; a session rule would promise too much.
  const bypass = useChatStore((s) => s.chats[chatId]?.permissionMode === 'bypassPermissions');
  if (denying) {
    return (
      <View style={{ gap: space.sm, padding: space.md }}>
        <TextInput
          testID="permission-reason-input"
          autoFocus
          multiline
          value={denyReason}
          onChangeText={setDenyReason}
          placeholder="Tell Claude why (optional)"
          placeholderTextColor={colors.ink3}
          style={{
            ...typography.body,
            color: colors.ink,
            backgroundColor: colors.bgSoft,
            borderRadius: radii.md,
            padding: space.md,
          }}
        />
        <Group>
          <Row
            testID="permission-deny-confirm"
            title="Deny"
            titleColor={colors.red}
            onPress={() => requestId && respond(chatId, requestId, 'deny', denyReason.trim())}
          />
          <Row testID="permission-deny-cancel" title="Cancel" onPress={() => setDenying(false)} />
        </Group>
      </View>
    );
  }
  const options = [
    { key: 'approve', label: 'Yes', decision: 'approve' },
    {
      key: 'approve_session',
      label: `Yes, allow all ${entry.tool ?? 'tools'} during this session`,
      decision: 'approve_with_session_allow',
    },
    { key: 'deny', label: 'No, tell Claude what to do differently', decision: 'deny' },
  ] as const;
  return (
    <>
      {options
        .filter((opt) => opt.key !== 'approve_session' || !bypass)
        .map((opt, i) => (
          <Row
            key={opt.key}
            testID={`permission-option-${opt.key}`}
            title={`${i + 1}. ${opt.label}`}
            titleColor={opt.decision === 'approve' ? colors.leafSoft : colors.ink}
            onPress={() => {
              if (!requestId) return;
              if (opt.key === 'deny') setDenying(true);
              else respond(chatId, requestId, opt.decision);
            }}
          />
        ))}
    </>
  );
}
