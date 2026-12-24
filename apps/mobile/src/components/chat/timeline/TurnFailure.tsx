import React from 'react';
import { loggedOf } from '@patch/wire/rows';
import { Pressable, Text, View } from 'react-native';
import { providerLabelForModel, turnFailureView, type TurnFailure as Failure } from '@patch/wire';
import { retrySource, retryTurn } from '../../../lib/turnForks';
import { type ChatEventEntry, useChatStore, changeNow } from '@patch/client';
import { space, typography, useTheme } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';

/** The user message a failure row is about, when the failure is still that turn's current one and the chat is idle: the one failure that offers Continue and Retry. */
function useLiveTurn(
  chatId: string,
  turnSeq: number | undefined,
  failureSeq: number | undefined,
): (ChatEventEntry & { seq: number }) | undefined {
  return useChatStore((s) => {
    if (turnSeq === undefined || s.chats[chatId]?.chatStatus?.state === 'running') return undefined;
    const timeline = loggedOf(s.timelines[chatId] ?? []);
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
  // The failure this Continue is for: a newer one makes a Continue held for the link stale.
  const failedTurnId = useChatStore((s) => s.chats[chatId]?.chatStatus?.lastEnd?.turnId);
  const live = turn !== undefined;
  const [open, setOpen] = React.useState(false);
  const { headline, note, details } = turnFailureView(failure, agent);
  const canRetry = turn !== undefined && retrySource(chatId, turn) !== null;
  const link = { ...typography.meta, color: colors.red } as const;
  return (
    <Group testID="turn-failure" style={{ marginBottom: space.sm }}>
      <View>
        <Row
          title={headline}
          titleTestID="turn-failure-head"
          titleColor={colors.red}
          subtitle={note !== undefined && live ? note : undefined}
          right={
            <>
              {live ? (
                <Pressable
                  accessibilityRole="button"
                  testID="turn-failure-continue"
                  onPress={() =>
                    changeNow('chat.continue', {
                      chatId,
                      ...(failedTurnId !== undefined ? { turnId: failedTurnId } : {}),
                    })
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
            </>
          }
        />
        {details !== undefined ? (
          <Pressable
            accessibilityRole="button"
            testID="turn-failure-details"
            onPress={() => setOpen((o) => !o)}
            style={{ paddingHorizontal: space.md + 2, paddingBottom: space.sm }}
          >
            <Text style={{ ...typography.meta, color: colors.ink3 }}>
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
    </Group>
  );
}
