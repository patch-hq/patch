import React from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  providerLabelForModel,
  turnFailureView,
  type TurnFailure as Failure,
  type WireEvent,
} from '@patch/wire';
import { getWs } from '../../../api/ws';
import { retrySource, retryTurn } from '../../../lib/turnForks';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { radii, space, textMin, typography, useTheme } from '../../../lib/theme';

/** The user message a failure row is about, when the failure is still that turn's current one and the chat is idle: the one failure that offers Continue and Retry. */
function useLiveTurn(
  chatId: string,
  turnSeq: number | undefined,
  failureSeq: number | undefined,
): ChatEventEntry | undefined {
  return useChatStore((s) => {
    if (turnSeq === undefined || s.chats[chatId]?.chatStatus?.state === 'running') return undefined;
    const timeline = s.timelines[chatId] ?? [];
    for (let i = timeline.length - 1; i >= 0; i--) {
      const e = timeline[i]!;
      if (e.kind === 'message' && e.role === 'user') {
        return e.seq === turnSeq && e.turnFailure?.seq === failureSeq ? e : undefined;
      }
    }
    return undefined;
  });
}

/**
 * The one display of a turn that did not finish, drawn as its own row after
 * everything the turn drew. `turnSeq` is the user message it failed on;
 * Continue and Retry show only on the newest one of an idle chat.
 * What the provider said sits under Details.
 */
export function TurnFailure({
  chatId,
  failure,
  turnSeq,
}: {
  chatId: string;
  failure: Omit<Failure, 'seq'> & { seq?: number };
  turnSeq?: number;
}): React.ReactElement {
  const colors = useTheme();
  const agent = useChatStore((s) => providerLabelForModel(s.chats[chatId]?.model ?? null));
  const turn = useLiveTurn(chatId, turnSeq, failure.seq);
  const live = turn !== undefined;
  const [open, setOpen] = React.useState(false);
  const { headline, note, details } = turnFailureView(failure, agent);
  const canRetry = turn !== undefined && retrySource(chatId, turn) !== null;
  const link = { color: colors.red, textDecorationLine: 'underline' } as const;
  return (
    <View
      testID="turn-failure"
      style={{
        backgroundColor: live ? colors.diffDel : undefined,
        padding: live ? space.md : 0,
        borderRadius: radii.lg,
        marginBottom: space.sm,
        borderWidth: live ? 1 : 0,
        borderColor: colors.red,
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.md }}>
        <Text testID="turn-failure-head" style={{ color: colors.red, flexShrink: 1 }}>
          {headline}
        </Text>
        {live ? (
          <Pressable
            accessibilityRole="button"
            testID="turn-failure-continue"
            onPress={() =>
              getWs().send({ type: 'chat.continue_request', chatId } satisfies WireEvent)
            }
          >
            <Text style={link}>Continue</Text>
          </Pressable>
        ) : null}
        {canRetry ? (
          <Pressable
            accessibilityRole="button"
            testID="turn-failure-retry"
            onPress={() => retryTurn(chatId, turn!)}
          >
            <Text style={link}>Retry</Text>
          </Pressable>
        ) : null}
      </View>
      {note !== undefined && live ? (
        <Text style={{ ...typography.meta, color: colors.ink3, marginTop: space.xs }}>{note}</Text>
      ) : null}
      {details !== undefined ? (
        <Pressable
          accessibilityRole="button"
          testID="turn-failure-details"
          onPress={() => setOpen((o) => !o)}
        >
          <Text style={{ fontSize: textMin, color: colors.ink3, marginTop: space.xs }}>
            {open ? 'Hide details' : 'Details'}
          </Text>
          {open ? (
            <Text
              selectable
              style={{ ...typography.meta, color: colors.ink3, marginTop: space.xs }}
            >
              {details}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}
