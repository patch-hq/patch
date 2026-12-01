import React from 'react';
import { ASK_USER_QUESTION } from '../../../lib/askUserQuestion';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { NO_TIMELINE, answerInputFocusedRef } from '../shared';
import { QuestionCard } from '../../QuestionCard';
import { fonts, radii, space, typography, useTheme } from '../../../lib/theme';
import { isRunning } from '../../../stores/types';
import { permissionDeliveryTracker } from '../../../lib/permissionDeliveryTracker';
import { sendQuestionActivity } from '../../../lib/questionActivity';

// The Yes / session-allow / No options of a pending permission card. Its own
// component because Deny opens a reason box, which needs state.
function PermissionOptions({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.JSX.Element {
  const colors = useTheme();
  const [denying, setDenying] = React.useState(false);
  const [denyReason, setDenyReason] = React.useState('');
  return (
    <View style={{ flexDirection: 'column', marginTop: space.sm }}>
      {denying ? (
        <View style={{ gap: space.sm }}>
          <TextInput
            testID="permission-reason-input"
            autoFocus
            multiline
            value={denyReason}
            onChangeText={setDenyReason}
            placeholder="Tell Claude why (optional)"
            placeholderTextColor={colors.ink3}
            style={{
              color: colors.ink,
              borderWidth: 1,
              borderColor: colors.divider,
              borderRadius: radii.md,
              padding: space.md,
              backgroundColor: colors.paperRaised,
            }}
          />
          <Pressable
            testID="permission-deny-confirm"
            onPress={() => {
              if (!entry.requestId) return;
              const reason = denyReason.trim();
              permissionDeliveryTracker.send({
                type: 'chat.permission_response',
                chatId,
                requestId: entry.requestId,
                approve: false,
                decision: 'deny',
                ...(reason ? { reason } : {}),
              });
              useChatStore.getState().resolvePermission(chatId, entry.requestId, 'deny');
            }}
            style={{
              backgroundColor: colors.paperRaised,
              borderWidth: 1,
              borderColor: colors.divider,
              padding: space.md,
              borderRadius: radii.md,
            }}
          >
            <Text style={{ ...typography.label, color: colors.ink }}>Deny</Text>
          </Pressable>
          <Pressable testID="permission-deny-cancel" onPress={() => setDenying(false)}>
            <Text style={{ ...typography.label, color: colors.ink2 }}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}
      {(
        [
          { key: 'approve', label: 'Yes', approve: true, decision: 'approve' },
          {
            key: 'approve_session',
            // Mirrors Claude Code's option 2 wording (spec/15 § Chat detail); the session-allow decision adds
            // a rule to the SDK session so the tool stops asking for the rest of it.
            label: `Yes, allow all ${entry.tool ?? 'tools'} during this session`,
            approve: true,
            decision: 'approve_with_session_allow',
          },
          {
            key: 'deny',
            label: 'No, tell Claude what to do differently',
            approve: false,
            decision: 'deny',
          },
        ] as const
      )
        // Under bypass every call is already allowed; a card here is a
        // safety check (e.g. a delete) which a session rule does not
        // silence, so "allow all <tool>" would promise too much.
        .filter(
          (opt) =>
            !denying &&
            (opt.key !== 'approve_session' ||
              useChatStore.getState().chats[chatId]?.permissionMode !== 'bypassPermissions'),
        )
        .map((opt, i) => (
          <Pressable
            key={opt.key}
            testID={`permission-option-${opt.key}`}
            onPress={() => {
              if (!entry.requestId) return;
              if (opt.key === 'deny') {
                setDenying(true);
                return;
              }
              permissionDeliveryTracker.send({
                type: 'chat.permission_response',
                chatId,
                requestId: entry.requestId,
                approve: opt.approve,
                decision: opt.decision,
              });
              // Answer the card locally rather than wait for the host's echo, or the options stay tappable over the
              // round trip. Session-allow resolves as a plain approve for display.
              useChatStore
                .getState()
                .resolvePermission(chatId, entry.requestId, opt.approve ? 'approve' : 'deny');
            }}
            style={{
              backgroundColor: opt.approve ? colors.leaf : colors.paperRaised,
              borderWidth: 1,
              borderColor: opt.approve ? colors.leaf : colors.divider,
              paddingVertical: space.md,
              paddingHorizontal: space.md,
              borderRadius: radii.md,
              marginTop: space.sm,
            }}
          >
            <Text
              style={{
                ...typography.label,
                color: opt.approve ? colors.onAccent : colors.ink,
              }}
            >
              {`${i + 1}. ${opt.label}`}
            </Text>
          </Pressable>
        ))}
    </View>
  );
}

/**
 * The outcome line of an answered permission card. An approved call that has not returned yet shows a
 * spinner, so "Approved" never reads as a finished card while the command is still going.
 */
function PermissionOutcome({
  chatId,
  entry,
  resolved,
}: {
  chatId: string;
  entry: ChatEventEntry;
  resolved: 'approve' | 'deny';
}): React.ReactElement {
  const colors = useTheme();
  const running = useChatStore((s) => {
    if (resolved !== 'approve' || entry.permissionCancelled) return false;
    if (!isRunning(s.chats[chatId])) return false;
    const tl = s.timelines[chatId] ?? NO_TIMELINE;
    const idx = tl.findIndex((e) => e.kind === 'permission' && e.requestId === entry.requestId);
    return idx >= 0 && !tl.slice(idx + 1).some((e) => e.kind === 'tool_result');
  });
  const label =
    resolved === 'approve'
      ? entry.permissionCancelled
        ? 'Not run: the turn was stopped before your approval arrived'
        : running
          ? 'Approved, running'
          : 'Approved'
      : 'Denied';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}>
      {running ? (
        <ActivityIndicator testID="permission-running" size="small" color={colors.ink3} />
      ) : null}
      <Text
        testID="permission-outcome"
        style={{
          ...typography.meta,
          color: colors.ink3,
          marginLeft: running ? space.sm : 0,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

export function PermissionItem({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  const colors = useTheme();
  // spec/15 § Chat detail — the agent asking the user to choose is a question card, not Approve/Deny.
  if (entry.tool === ASK_USER_QUESTION) {
    return (
      <QuestionCard
        entry={entry}
        onInputFocusChange={(focused) => {
          answerInputFocusedRef.current = focused;
        }}
        onAnswer={(requestId, answers) => {
          // Routed through permissionDeliveryTracker, not a bare send: an answer given right after foregrounding
          // from a push is likely mid-reconnect, and the tracker redelivers until it sees the host's echo.
          permissionDeliveryTracker.send({
            type: 'chat.permission_response',
            chatId,
            requestId,
            approve: true,
            decision: 'approve_with_edits',
            editedNewString: JSON.stringify(answers),
          });
          useChatStore.getState().resolvePermission(chatId, requestId, 'approve', answers);
        }}
        onCancel={(requestId) => {
          permissionDeliveryTracker.send({
            type: 'chat.permission_response',
            chatId,
            requestId,
            approve: false,
          });
          useChatStore.getState().resolvePermission(chatId, requestId, 'deny');
        }}
        onActivity={() => sendQuestionActivity(chatId)}
      />
    );
  }
  // An ANSWERED request is history: the quiet card, and no options (a second tap would send a
  // duplicate response for a resolved requestId).
  const resolved = entry.permissionResolved;
  return (
    <View
      testID={resolved ? 'permission-resolved' : 'permission'}
      style={{
        backgroundColor: resolved ? colors.bgSoft : colors.waitingTint,
        padding: space.md,
        borderRadius: radii.lg,
        marginBottom: space.sm,
        borderWidth: 1,
        borderColor: resolved ? colors.lineSoft : colors.amber,
      }}
    >
      <Text style={{ fontFamily: fonts.bodyBold, color: resolved ? colors.ink2 : colors.ink }}>
        Permission needed: {entry.tool}
      </Text>
      {entry.permissionDescription ? (
        <Text style={{ color: resolved ? colors.ink3 : colors.ink2, marginTop: 4 }}>
          {entry.permissionDescription}
        </Text>
      ) : null}
      {resolved ? (
        <PermissionOutcome chatId={chatId} entry={entry} resolved={resolved} />
      ) : (
        <PermissionOptions chatId={chatId} entry={entry} />
      )}
    </View>
  );
}
