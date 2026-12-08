// A background task's full text: description, command and its output tail (re-read while it runs).

import React, { useEffect, useState, type ReactElement } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import type { RunningItem } from '@patch/wire';
import { isEnded } from '../../../../stores/running';
import { api } from '../../../../api/rest';
import { fonts, space, textMin, useTheme } from '../../../../lib/theme';

const LOG_POLL_MS = 3_000;

function useWatchLog(
  chatId: string,
  taskId: string,
  running: boolean,
): { output: string | null; error: string | null } {
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const res = await api.watchOutput(chatId, taskId);
        if (!live) return;
        setOutput(res.output);
        setError(null);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    };
    void load();
    const timer = running ? setInterval(() => void load(), LOG_POLL_MS) : null;
    return () => {
      live = false;
      if (timer !== null) clearInterval(timer);
    };
  }, [chatId, taskId, running]);
  return { output, error };
}

export function BackgroundTaskDetail({
  chatId,
  task,
}: {
  chatId: string;
  task: Extract<RunningItem, { kind: 'watch' }>;
}): ReactElement {
  const colors = useTheme();
  const { output, error } = useWatchLog(chatId, task.id, !isEnded(task));
  return (
    <View testID="background-task-detail" style={{ gap: space.sm }}>
      <Text testID="background-task-modal-description" selectable style={{ color: colors.ink }}>
        {task.label}
      </Text>
      <Text
        testID="background-task-modal-command"
        selectable
        style={{ color: colors.ink2, fontFamily: fonts.mono, fontSize: textMin }}
      >
        {task.command}
      </Text>
      {error !== null ? (
        <Text testID="background-task-modal-log-error" style={{ color: colors.red }}>
          Couldn't load the log: {error}
        </Text>
      ) : output === null ? (
        <ActivityIndicator size="small" color={colors.ink2} />
      ) : (
        <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled>
          <Text
            testID="background-task-modal-log-text"
            selectable
            style={{ color: colors.ink2, fontFamily: fonts.mono, fontSize: textMin }}
          >
            {output === '' ? 'No output yet.' : output}
          </Text>
        </ScrollView>
      )}
    </View>
  );
}
