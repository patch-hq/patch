import React from 'react';
import { TextInput, View } from 'react-native';
import { type ChatEventEntry, answerPermission, useHostName, useChatStore } from '@patch/client';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';

/** Tools whose session-allow is stored for the host: the browser's Computer use and Screen control. */
const HOST_STORED_TOOLS = new Set(['Computer use', 'Screen control']);

/** The Approve / session-allow / Deny rows of a pending permission card; Deny opens a reason box. */
export function PermissionOptions({
  chatId,
  entry,
  allShown = true,
  onApprove,
}: {
  chatId: string;
  entry: ChatEventEntry;
  /** Until then the request can only be denied. */
  allShown?: boolean;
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
  const hostName = useHostName(hostId);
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
          placeholder="Reason (optional)"
          placeholderTextColor={colors.ink3}
          style={{
            ...typography.body,
            color: colors.ink,
            backgroundColor: colors.bgSoft,
            borderRadius: radii.radius,
            padding: space.md,
          }}
        />
        <Group>
          <Row
            testID="permission-deny-confirm"
            title="Deny"
            titleColor={colors.red}
            onPress={() =>
              requestId && void answerPermission({ chatId, requestId }, 'deny', denyReason.trim())
            }
          />
          <Row testID="permission-deny-cancel" title="Cancel" onPress={() => setDenying(false)} />
        </Group>
      </View>
    );
  }
  const options = [
    { key: 'approve', label: 'Approve', decision: 'approve' },
    {
      key: 'approve_session',
      label: storedForHost
        ? entry.tool === 'Screen control' && hostName
          ? `Always allow on ${hostName}`
          : 'Always allow'
        : `Allow all ${entry.tool ?? 'tools'} this session`,
      decision: 'approve_with_session_allow',
    },
    { key: 'deny', label: 'Deny', decision: 'deny' },
  ] as const;
  return (
    <>
      {options
        .filter((opt) => opt.key !== 'approve_session' || !bypass || storedForHost)
        .map((opt, i) => {
          const held = !allShown && opt.key !== 'deny';
          return (
            <Row
              key={opt.key}
              testID={`permission-option-${opt.key}`}
              title={`${i + 1}. ${opt.label}`}
              titleColor={
                held ? colors.ink3 : opt.decision === 'approve' ? colors.leafSoft : colors.ink
              }
              onPress={
                held
                  ? undefined
                  : () => {
                      if (!requestId) return;
                      if (opt.key === 'deny') setDenying(true);
                      else {
                        void answerPermission({ chatId, requestId }, opt.decision);
                        onApprove?.();
                      }
                    }
              }
            />
          );
        })}
    </>
  );
}
