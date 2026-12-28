import React from 'react';
import { errorCopy, screenPermissionSteps, type ScreenBlocked } from '@patch/wire';
import { api } from '../../../api/rest';
import { driveScreen } from '../../../lib/screenDrive';
import {
  type ChatEventEntry,
  useHostName,
  useChatStore,
  useScreenSession,
  usePreferencesStore,
  requirePreferences,
  notApprovedWord,
} from '@patch/client';
import { useUiStore } from '../../../stores/uiStore';
import { space } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { PermissionOptions } from './PermissionOptions';

// Screen control's card (design/screen-first-use), as the web draws it: the computer and what it
// still needs; once approved, the wait for someone at the computer (Open again, Cancel), then
// Ready. Approving also turns Computer use on for the account.

/** What this host still needs from its person, fetched once when the card appears. */
function useHostBlocked(hostId: string): ScreenBlocked | undefined {
  const [blocked, setBlocked] = React.useState<ScreenBlocked | undefined>();
  React.useEffect(() => {
    if (!hostId) return;
    let alive = true;
    void api.computerUse().then(
      (r) => alive && setBlocked(r.hosts.find((h) => h.hostId === hostId)?.screen?.blocked),
      (e: Error) => console.warn('[screen-control] status failed', e.message),
    );
    return () => {
      alive = false;
    };
  }, [hostId]);
  return blocked;
}

function turnOnComputerUse(): void {
  if (requirePreferences().experimentalComputerUse === true) return;
  void usePreferencesStore
    .getState()
    .update({ experimentalComputerUse: true })
    .catch((e: Error) =>
      useUiStore.getState().pushError(errorCopy.failed('update'), { detail: e }),
    );
}

export function ScreenControlPermission({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  const resolved = entry.permissionResolved;
  const approved = resolved === 'approve' && !entry.permissionCancelled;
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const hostName = useHostName(hostId);
  const session = useScreenSession(chatId);
  const hostBlocked = useHostBlocked(hostId);
  // Only the chat's newest card follows the session; older ones are history.
  const latest = useChatStore(
    (s) =>
      (s.timelines[chatId] ?? []).findLast(
        (e) => e.kind === 'permission' && e.tool === entry.tool && e.seq !== undefined,
      )?.seq === entry.seq,
  );
  const live = approved && latest ? session : undefined;
  const callRunning = live?.driver === 'agent';
  const waitingFor = live?.waitingFor;
  const blocked = waitingFor ?? (resolved ? undefined : hostBlocked);
  const waiting = waitingFor !== undefined;
  const on = hostName === null ? '' : ` on ${hostName}`;
  const run = (verb: 'permission', call: () => Promise<{ error?: string }>): void =>
    void call().then(
      (r) => {
        if (r.error) {
          useUiStore.getState().pushError(errorCopy.failed(verb), { detail: new Error(r.error) });
        }
      },
      (e: Error) => useUiStore.getState().pushError(errorCopy.failed(verb), { detail: e }),
    );

  let chip: React.ReactElement | undefined;
  let note: string | undefined;
  if (!resolved) {
    chip = blocked ? <StateChip tone="warn">Needs {blocked.label}</StateChip> : undefined;
    note = `Lets the agent use apps, mouse and keyboard.${blocked?.canOpenSettings ? ` You allow it once${on}.` : ''}`;
  } else if (waiting && blocked) {
    chip = <StateChip tone="warn">Waiting{hostName === null ? '' : ` for ${hostName}`}</StateChip>;
    note = blocked.canOpenSettings
      ? `${hostName === null ? '' : `On ${hostName}: `}${screenPermissionSteps(blocked.label)}`
      : `${hostName === null ? 'Someone' : `Someone at ${hostName}`} has to allow ${blocked.label}.`;
  } else if (approved) {
    chip = <StateChip tone="ok">{callRunning ? 'Ready' : 'Approved'}</StateChip>;
    note = callRunning ? 'The agent is carrying on.' : undefined;
  } else {
    chip = <StateChip tone="quiet">{notApprovedWord(entry)}</StateChip>;
  }

  return (
    <Group
      testID={resolved && !waiting ? 'permission-resolved' : 'permission'}
      style={{ marginBottom: space.sm }}
    >
      <Row
        title={`Screen control${on}`}
        subtitle={note}
        subtitleTestID="screen-control-note"
        right={chip}
      />
      {resolved ? null : (
        <PermissionOptions chatId={chatId} entry={entry} onApprove={turnOnComputerUse} />
      )}
      {waiting ? (
        <>
          <Row
            testID="screen-control-open-again"
            title="Open again"
            onPress={() => run('permission', () => api.openScreenPermission(hostId))}
          />
          <Row
            testID="screen-control-cancel"
            title="Cancel"
            onPress={() => driveScreen(chatId, 'stop')}
          />
        </>
      ) : null}
    </Group>
  );
}
