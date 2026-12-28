// One run of a job: a dot for how it went, when, and what it says. A skipped run gives the check's
// reason and a broken check gives its full reason, both readable in full. A run that made a chat
// opens it.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { runWords } from '@patch/client';
import type { JobRunStatus } from '@patch/wire/jobs';
import { radii, space, typography, useTheme } from '../../lib/theme';

export interface RunRowData {
  ts: number;
  status: JobRunStatus;
  error?: string;
  action?: { chatId?: string; exitCode?: number | null; output?: string };
}

type Tone = 'ok' | 'skip' | 'bad' | 'wait';

/** How a run reads at a glance. */
export function toneOf(status: JobRunStatus): Tone {
  switch (status) {
    case 'ok':
      return 'ok';
    case 'gate-held':
    case 'filter-rejected':
      return 'skip';
    case 'buffered':
    case 'queued':
      return 'wait';
    default:
      return 'bad';
  }
}

export function RunRow({
  run,
  time,
  title,
  onOpenChat,
}: {
  run: RunRowData;
  /** When it ran, in the words of the screen (already in the account's zone). */
  time: string;
  /** What a run that started a chat is called, when it is known. */
  title: string | null;
  onOpenChat: (chatId: string) => void;
}): React.ReactElement {
  const colors = useTheme();
  const words = runWords(run);
  const tone = toneOf(run.status);
  const chatId = run.action?.chatId;
  // Some reasons already say how it exited.
  const exit =
    run.status === 'gate-error' &&
    typeof run.action?.exitCode === 'number' &&
    !/\bexit(ed)?\b/i.test(words.reason ?? '')
      ? `exit ${run.action.exitCode}`
      : null;
  // A skip's line already carries its reason; a fault shows its reason beneath its label.
  const headline = tone === 'ok' && title !== null ? title : words.line;
  const showReason = run.status !== 'gate-held' && words.reason !== null;
  const dot =
    tone === 'ok'
      ? colors.leaf
      : tone === 'bad'
        ? colors.red
        : tone === 'wait'
          ? colors.waiting
          : colors.ink3;
  return (
    <Pressable
      testID="run-row"
      disabled={chatId === undefined}
      onPress={() => (chatId === undefined ? undefined : onOpenChat(chatId))}
      accessibilityRole={chatId === undefined ? undefined : 'button'}
      style={{
        flexDirection: 'row',
        gap: space.md,
        paddingVertical: space.md,
        paddingHorizontal: space.lg,
        borderTopWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      <View
        style={{
          width: 10,
          height: 10,
          marginTop: 6,
          borderRadius: radii.pill,
          borderWidth: tone === 'skip' ? 1 : 0,
          borderColor: dot,
          backgroundColor: tone === 'skip' ? 'transparent' : dot,
        }}
      />
      <Text style={{ ...typography.secondary, color: colors.ink2, width: 56 }}>{time}</Text>
      <View style={{ flex: 1 }}>
        <Text style={{ ...typography.body, color: colors.ink }}>{headline}</Text>
        {showReason ? (
          <Text testID="run-reason" style={{ ...typography.meta, color: colors.red, marginTop: 2 }}>
            {words.reason}
          </Text>
        ) : null}
      </View>
      {exit !== null ? <Text style={{ ...typography.meta, color: colors.red }}>{exit}</Text> : null}
    </Pressable>
  );
}
