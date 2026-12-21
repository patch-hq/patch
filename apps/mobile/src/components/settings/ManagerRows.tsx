// The Manager's own rows on Settings → Manager (spec/06 § Finished chats, § Bounded context).

import React from 'react';
import { Alert } from 'react-native';
import { SPECIAL_THREAD_IDS, count, finishedStatusLine } from '@patch/wire';
import { api } from '../../api/rest';
import { Row } from '../ui/Row';
import { SettingsButton } from './ui';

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
              .catch((e: Error) => Alert.alert('Could not clear the session', e.message));
          }}
        />
      }
    />
  );
}
