import React from 'react';
import { TextInput, View } from 'react-native';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { permissionDeliveryTracker } from '../../../lib/permissionDeliveryTracker';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { hostNameOf, usePresenceStore } from '../../../stores/presenceStore';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';

type Decision = 'approve' | 'approve_with_session_allow' | 'deny';

/** Tools whose session-allow is stored for the host: the browser's Computer use and Screen control. */
const HOST_STORED_TOOLS = new Set(['Computer use', 'Screen control']);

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
  onApprove,
}: {
  chatId: string;
  entry: ChatEventEntry;
  /** Runs alongside an approval (Screen control turns Computer use on). */
  onApprove?: () => void;
}): React.JSX.Element {
  const colors = useTheme();
  const [denying, setDenying] = React.useState(false);
  const [denyReason, setDenyReason] = React.useState('');
  const requestId = entry.requestId;
  // Under bypass every call is already allowed; a session rule would promise too much.
  const bypass = useChatStore((s) => s.chats[chatId]?.permissionMode === 'bypassPermissions');
  // The host's computer-use gates store their third answer for the whole host, not the session.
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId).trim());
  const storedForHost = entry.tool !== undefined && HOST_STORED_TOOLS.has(entry.tool);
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
      label: storedForHost
        ? entry.tool === 'Screen control' && hostName
          ? `Always allow on ${hostName}`
          : 'Always allow'
        : `Yes, allow all ${entry.tool ?? 'tools'} during this session`,
      decision: 'approve_with_session_allow',
    },
    { key: 'deny', label: 'No, tell Claude what to do differently', decision: 'deny' },
  ] as const;
  return (
    <>
      {options
        .filter((opt) => opt.key !== 'approve_session' || !bypass || storedForHost)
        .map((opt, i) => (
          <Row
            key={opt.key}
            testID={`permission-option-${opt.key}`}
            title={`${i + 1}. ${opt.label}`}
            titleColor={opt.decision === 'approve' ? colors.leafSoft : colors.ink}
            onPress={() => {
              if (!requestId) return;
              if (opt.key === 'deny') setDenying(true);
              else {
                respond(chatId, requestId, opt.decision);
                onApprove?.();
              }
            }}
          />
        ))}
    </>
  );
}
