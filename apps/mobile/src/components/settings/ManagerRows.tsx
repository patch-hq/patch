// The Manager's own rows on Settings → Manager: its home, finished chats and session
// (spec/06 § Finished chats, § Bounded context).

import React from 'react';
import { Switch } from 'react-native';
import { useRouter } from 'expo-router';
import { hostNameOf, useChatRow, usePresenceStore } from '@patch/client';
import { SPECIAL_THREAD_IDS, count, finishedStatusLine } from '@patch/wire';
import { api } from '../../api/rest';
import { Row } from '../ui/Row';
import { SettingsButton } from './ui';
import { reportFailure } from '../../lib/dialogs';
import { toggleDisabled } from '../../lib/chatMeta';
import { useTheme } from '../../lib/theme';

/** Auto manager is the Manager's `disabled` flag turned the other way round (spec/06 § Auto manager). */
export function ManagerAuto(): React.ReactElement {
  const colors = useTheme();
  const row = useChatRow(SPECIAL_THREAD_IDS.manager);
  const auto = row !== undefined && !row.disabled;
  return (
    <Row
      title="Auto manager"
      right={
        <Switch
          testID="manager-auto"
          accessibilityLabel="Auto manager"
          value={auto}
          disabled={!row}
          onValueChange={() => void toggleDisabled(SPECIAL_THREAD_IDS.manager)}
          trackColor={{ false: colors.divider, true: colors.leafSoft }}
          thumbColor={auto ? colors.leaf : colors.paper}
        />
      }
    />
  );
}

/** Home → the host and folder the Manager chat lives in; Move is the ordinary chat move. */
export function ManagerHome(): React.ReactElement {
  const router = useRouter();
  const row = useChatRow(SPECIAL_THREAD_IDS.manager);
  const host = usePresenceStore((s) => (row ? s.hosts[row.hostId] : undefined));
  const sub = row ? `${host ? hostNameOf(host, row.hostId) : row.hostId} · ${row.folder}` : '';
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
function useFinishedStatusLine(): string {
  const [line, setLine] = React.useState('Loading…');
  React.useEffect(() => {
    let live = true;
    const load = (): void => {
      api
        .getManagerFinished()
        .then((s) => live && setLine(finishedStatusLine(s)))
        .catch((e: Error) => live && setLine(`Could not read finished chats: ${e.message}`));
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return line;
}

export function ManagerFinishedStatus(): React.ReactElement {
  return (
    <Row
      title="Finished chats"
      subtitle={useFinishedStatusLine()}
      subtitleTestID="manager-finished-status"
    />
  );
}

/** Context → This session (spec/06 § Bounded context), with Clear. */
export function ManagerSession(): React.ReactElement {
  const [session, setSession] = React.useState<
    { messages: number; startedAt: number } | null | undefined | 'error'
  >(undefined);
  const load = React.useCallback(() => {
    api
      .getChat(SPECIAL_THREAD_IDS.manager)
      .then((r) => setSession(r.session ?? null))
      .catch(() => setSession('error'));
  }, []);
  React.useEffect(load, [load]);
  const text =
    session === 'error'
      ? 'Could not read the session'
      : session === undefined
        ? 'Loading…'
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
        <SettingsButton
          label="Clear"
          testID="manager-clear"
          disabled={session === null || session === undefined || session === 'error'}
          onPress={() => {
            api
              .rotateChat(SPECIAL_THREAD_IDS.manager, { carry: false })
              .then(load)
              .catch((e: Error) => reportFailure('clear session', e));
          }}
        />
      }
    />
  );
}
