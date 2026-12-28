// A background task's full text: description, command and its output tail (re-read while it runs).

import React, { useEffect, type ReactElement } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { isLive, type RunningItem } from '@patch/wire';
import { api } from '../../../../api/rest';
import { fonts, space, textMin, useTheme } from '../../../../lib/theme';
import { useScreenLoad } from '@patch/client';
import { NotLoaded } from '../../../NotLoaded';

const LOG_POLL_MS = 3_000;

function useWatchLog(chatId: string, taskId: string, running: boolean) {
  const read = useScreenLoad(`${chatId}:${taskId}`, () => api.watchOutput(chatId, taskId));
  const { refresh } = read;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), LOG_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, running]);
  return read;
}

export function BackgroundTaskDetail({
  chatId,
  task,
}: {
  chatId: string;
  task: Extract<RunningItem, { kind: 'watch' }>;
}): ReactElement {
  const colors = useTheme();
  const log = useWatchLog(chatId, task.id, isLive(task));
  const output = log.value?.output ?? null;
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
      {output === null ? (
        <View testID={log.view === 'failed' ? 'background-task-modal-log-error' : undefined}>
          <NotLoaded
            view={log.view}
            error={log.error === null ? null : `Couldn't load the log: ${log.error}`}
            onRetry={() => void log.retry()}
          />
        </View>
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
