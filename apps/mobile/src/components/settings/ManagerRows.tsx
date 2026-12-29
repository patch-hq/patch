// The Manager's own rows on Settings → Manager: its home, finished chats and session
// (spec/06 § Finished chats, § Bounded context).

import React from 'react';
import { useRouter } from 'expo-router';
import { useChatRow, useHostName, useScreenLoad, waitWords } from '@patch/client';
import { SPECIAL_THREAD_IDS, count, finishedStatusLine } from '@patch/wire';
import { api } from '../../api/rest';
import { Row } from '../ui/Row';
import { SettingsButton, ToggleSwitch } from './ui';
import { reportFailure } from '../../lib/dialogs';
import { toggleDisabled } from '../../lib/chatMeta';

/** Auto manager is the Manager's `disabled` flag turned the other way round (spec/06 § Auto manager). */
export function ManagerAuto(): React.ReactElement {
  const row = useChatRow(SPECIAL_THREAD_IDS.manager);
  const auto = row !== undefined && !row.disabled;
  return (
    <Row
      title="Auto manager"
      right={
        <ToggleSwitch
          testID="manager-auto"
          label="Auto manager"
          value={auto}
          disabled={!row}
          onChange={() => void toggleDisabled(SPECIAL_THREAD_IDS.manager)}
        />
      }
    />
  );
}

/** Home → the host and folder the Manager chat lives in; Move is the ordinary chat move. */
export function ManagerHome(): React.ReactElement {
  const router = useRouter();
  const row = useChatRow(SPECIAL_THREAD_IDS.manager);
  const hostName = useHostName(row?.hostId ?? '');
  const sub = row ? `${hostName === null ? '' : `${hostName} · `}${row.folder}` : '';
  return (
    <Row
      testID="manager-home"
      title="Home host"
      subtitle={sub}
      right={
        <SettingsButton
          label="Move…"
          testID="manager-home-move"
          disabled={!row}
          onPress={() => router.push(`/chats/${SPECIAL_THREAD_IDS.manager}/move`)}
        />
      }
    />
  );
}

/** What is waiting for the Manager and when the last delivery went (spec/06 § Finished chats). */
function useFinishedStatusLine(): { line: string; retry?: () => void } {
  const read = useScreenLoad('manager-finished', () => api.getManagerFinished());
  // Read again every 30 seconds while the row is up.
  React.useEffect(() => {
    const timer = setInterval(() => void read.refresh(), 30_000);
    return () => clearInterval(timer);
  }, [read.refresh]);
  if (read.value !== undefined) return { line: finishedStatusLine(read.value) };
  const retry = (): void => void read.retry();
  if (read.view === 'failed')
    return { line: `Could not read finished chats: ${read.error}`, retry };
  return { line: waitWords(read.view), ...(read.view === 'slow' ? { retry } : {}) };
}

export function ManagerFinishedStatus(): React.ReactElement {
  const { line, retry } = useFinishedStatusLine();
  return (
    <Row
      title="Finished chats"
      subtitle={line}
      subtitleTestID="manager-finished-status"
      right={
        retry ? (
          <SettingsButton
            label="Retry"
            testID="manager-finished-retry"
            variant="quiet"
            onPress={retry}
          />
        ) : undefined
      }
    />
  );
}

/** Context → This session (spec/06 § Bounded context), with Clear. */
export function ManagerSession(): React.ReactElement {
  const read = useScreenLoad('manager-session', async () => {
    const r = await api.getChat(SPECIAL_THREAD_IDS.manager);
    return r.session ?? null;
  });
  const session = read.value;
  const load = (): void => void read.retry();
  const text =
    read.view === 'failed'
      ? 'Could not read the session'
      : session === undefined
        ? waitWords(read.view)
        : session === null
          ? 'No session yet'
          : `${count(session.messages, 'message')} · started ${new Date(
              session.startedAt,
            ).toLocaleString([], {
              hour: '2-digit',
              minute: '2-digit',
              day: 'numeric',
              month: 'short',
            })}`;
  return (
    <Row
      testID="manager-session"
      title="This session"
      subtitle={text}
      right={
        read.view === 'slow' || read.view === 'failed' ? (
          <SettingsButton
            label="Retry"
            testID="manager-session-retry"
            variant="quiet"
            onPress={load}
          />
        ) : (
          <SettingsButton
            label="Clear"
            testID="manager-clear"
            disabled={session === null || session === undefined}
            onPress={() => {
              api
                .rotateChat(SPECIAL_THREAD_IDS.manager, { carry: false })
                .then(load)
                .catch((e: Error) => reportFailure('clear session', e));
            }}
          />
        )
      }
    />
  );
}
