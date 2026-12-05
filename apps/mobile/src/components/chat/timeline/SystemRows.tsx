import React from 'react';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { type Href, useRouter } from 'expo-router';
import { INTERRUPTION_LINE } from './helpers';
import { Pressable, Text, View } from 'react-native';
import { draftLinkedChat, linkedChatError } from '../../../lib/linkedChat';
import { getWs } from '../../../api/ws';
import { presentFailure } from '../../../lib/usage';
import { radii, space, textMin, typography, useTheme } from '../../../lib/theme';
import { retrySource, retryTurn } from '../../../lib/sendQueue';
import { showMessageActions } from '../../MessageActions';
import { systemMessageSummary, taskNotificationSummary, errorCopy } from '@patch/wire';
import { useUiStore } from '../../../stores/uiStore';

// spec/15 ## Chat detail — a background task completion that arrived as a raw `<task-notification>`
// user turn: one collapsed line with the block's own summary, the raw block a tap away.
export function TaskNotificationItem({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  const content = entry.content ?? '';
  return (
    <QuietRow
      testID="bg-task-notice"
      summary={taskNotificationSummary(content) ?? 'Background task'}
      content={content}
      label="Background task"
    />
  );
}

/** The summary line for a user-role turn Patch started itself (same labels as web). */
export function automatedTurnSummary(entry: ChatEventEntry): string {
  if (entry.hookTrigger) {
    const names = entry.hookTrigger.hooks.map((h) => h.hookName).join(', ');
    return names.length > 0 ? `Hook blocked — ${names}` : 'Hook blocked';
  }
  if (entry.goalTrigger) {
    const reason = entry.goalTrigger.reason;
    return reason.length > 0 ? `Goal not met — ${reason}` : 'Goal not met';
  }
  return systemMessageSummary(entry.content ?? '', entry.origin === 'machine' ? 'machine' : 'job');
}

/** A turn Patch started itself (watch update, wake, todo, job, hook, goal): one collapsed line, never a user bubble. */
export function AutomatedTurnItem({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  return (
    <QuietRow
      testID="automated-turn"
      summary={automatedTurnSummary(entry)}
      content={entry.content ?? ''}
      label="Automated message"
    />
  );
}

function QuietRow({
  testID,
  summary,
  content,
  label,
}: {
  testID: string;
  summary: string;
  content: string;
  label: string;
}): React.ReactElement {
  const colors = useTheme();
  const [expanded, setExpanded] = React.useState(false);
  return (
    <View testID={testID} style={{ marginBottom: space.xs }}>
      <Pressable
        testID={`${testID}-summary`}
        onPress={() => setExpanded((v) => !v)}
        onLongPress={() => showMessageActions(content)}
        delayLongPress={350}
        style={{ flexDirection: 'row', alignItems: 'center' }}
        accessibilityLabel={`${label} — tap to ${expanded ? 'collapse' : 'expand'}`}
      >
        {expanded ? (
          <ChevronDown size={14} color={colors.ink3} />
        ) : (
          <ChevronRight size={14} color={colors.ink3} />
        )}
        <Text
          style={{ ...typography.meta, color: colors.ink3, marginLeft: space.xs, flexShrink: 1 }}
          numberOfLines={1}
        >
          {summary}
        </Text>
      </Pressable>
      {expanded ? (
        <Text style={{ ...typography.code, color: colors.ink2, marginTop: space.xs }} selectable>
          {content}
        </Text>
      ) : null}
    </View>
  );
}

/** The quiet line a returned host writes into the record: `Mac was offline 16:41 to 17:02`. */
export function HostWasOfflineLine({
  hostName,
  span,
}: {
  hostName: string;
  span: string;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      testID="host-line"
      style={{
        flexDirection: 'row',
        justifyContent: 'center',
        gap: space.sm,
        marginVertical: space.md,
      }}
    >
      <Text style={{ fontSize: textMin, color: colors.ink3 }}>{hostName} was offline</Text>
      <Text style={{ fontSize: textMin, color: colors.ink3 }}>{span}</Text>
    </View>
  );
}

/**
 * Where a turn was cut off because its machine went down. The newest such line carries Continue while
 * the server says the chat is Interrupted; it sends `chat.continue_request`.
 */
export function CutOffLine({ chatId, seq }: { chatId: string; seq: number }): React.ReactElement {
  const colors = useTheme();
  const canContinue = useChatStore((s) => {
    if (s.chats[chatId]?.chatStatus?.state !== 'interrupted') return false;
    const lines = (s.timelines[chatId] ?? []).filter(
      (e) => e.kind === 'message' && e.role === 'system' && e.content === INTERRUPTION_LINE,
    );
    return lines.at(-1)?.seq === seq;
  });
  return (
    <View
      testID="turn-cut-off"
      style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.sm, alignItems: 'center' }}
    >
      <Text style={{ fontSize: textMin, color: colors.ink3 }}>Turn interrupted</Text>
      {canContinue ? (
        <Pressable
          testID="turn-cut-off-continue"
          accessibilityRole="button"
          onPress={() => getWs().send({ type: 'chat.continue_request', chatId })}
        >
          <Text style={{ color: colors.ink, textDecorationLine: 'underline' }}>Continue</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** spec/04 § Handoff budget — the divider row; a link row opens the chat it names. */
export function HandoffRow({ entry }: { entry: ChatEventEntry }): React.ReactElement {
  const router = useRouter();
  const colors = useTheme();
  const linked = entry.kind === 'handoff_link' ? entry.linkedChatId : undefined;
  return (
    <View
      testID={linked ? 'handoff-link' : 'handoff-divider'}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        marginBottom: space.sm,
      }}
    >
      <View style={{ flex: 1, height: 1, backgroundColor: colors.lineSoft }} />
      <Text
        onPress={linked ? () => router.push(`/chats/${linked}` as Href) : undefined}
        style={{ color: colors.ink3, fontSize: textMin, flexShrink: 1, textAlign: 'center' }}
      >
        {entry.content}
      </Text>
      <View style={{ flex: 1, height: 1, backgroundColor: colors.lineSoft }} />
    </View>
  );
}

/** spec/04 § Resume — where the model's memory of the chat ends, with Start a linked chat. */
export function SessionGoneRow({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): React.ReactElement {
  const router = useRouter();
  const colors = useTheme();
  const continued = useChatStore((s) => s.chats[chatId]?.continuedIn !== undefined);
  const [drafting, setDrafting] = React.useState(false);
  return (
    <View testID="session-gone" style={{ marginVertical: space.sm, gap: space.xs }}>
      <Text style={{ color: colors.ink3, fontSize: textMin, textAlign: 'center' }}>
        {entry.content}
      </Text>
      {continued ? null : (
        <Pressable
          testID="session-gone-linked-chat"
          accessibilityRole="button"
          disabled={drafting}
          onPress={() => {
            setDrafting(true);
            draftLinkedChat(chatId).then(
              (route) => router.push(route as Href),
              (err: unknown) => {
                setDrafting(false);
                useUiStore
                  .getState()
                  .pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) });
              },
            );
          }}
          style={{ alignSelf: 'center' }}
        >
          <Text style={{ color: colors.leaf, fontSize: textMin }}>Start a linked chat</Text>
        </Pressable>
      )}
    </View>
  );
}

export function TurnErrorRow({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <View
      accessibilityRole="alert"
      testID="turn-error"
      style={{
        backgroundColor: colors.diffDel,
        padding: space.md,
        borderRadius: radii.lg,
        marginBottom: space.sm,
        borderWidth: 1,
        borderColor: colors.red,
      }}
    >
      <Text style={{ color: colors.red }}>{presentFailure(entry.content ?? '')}</Text>
      {entry.errorCode && entry.errorCode !== 'sdk_error' ? (
        <Text style={{ ...typography.meta, color: colors.red, opacity: 0.75, marginTop: space.xs }}>
          {entry.errorCode}
        </Text>
      ) : null}
      {entry.errorCode === 'sdk_error' ? (
        // spec/12 § Retry vs Continue — Retry re-runs the message from the top; Continue keeps the work done so far.
        <View
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md, marginTop: space.sm }}
        >
          {retrySource(chatId, entry) !== null ? (
            <Pressable
              accessibilityRole="button"
              testID="turn-error-retry"
              onPress={() => retryTurn(chatId, entry)}
            >
              <Text style={{ color: colors.red, textDecorationLine: 'underline' }}>Retry</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            testID="turn-error-continue"
            onPress={() => getWs().send({ type: 'chat.continue_request', chatId })}
          >
            <Text style={{ color: colors.red, textDecorationLine: 'underline' }}>Continue</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
