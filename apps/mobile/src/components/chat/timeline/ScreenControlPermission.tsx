import React from 'react';
import { loggedOf } from '@patch/wire/rows';
import {
  errorCopy,
  runningScreenCall,
  screenPermissionSteps,
  type ScreenUseStatus,
} from '@patch/wire';
import { api } from '../../../api/rest';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { hostNameOf, usePresenceStore } from '../../../stores/presenceStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { isRunning } from '../../../stores/types';
import { useUiStore } from '../../../stores/uiStore';
import { space } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { StateChip } from '../../ui/StateChip';
import { NO_TIMELINE } from '../shared';
import { PermissionOptions } from './PermissionOptions';

// Screen control's card (design/screen-first-use), as the web draws it: the computer and what it
// still needs; once approved, the wait for someone at the computer (Open again, Cancel), then
// Ready. Approving also turns Computer use on for the account.

const POLL_MS = 2_000;

/** One host's Screen control status, fetched once and then every 2s while `poll` holds. */
function useHostScreen(hostId: string, poll: boolean): ScreenUseStatus | undefined {
  const [screen, setScreen] = React.useState<ScreenUseStatus | undefined>();
  React.useEffect(() => {
    if (!hostId) return;
    let alive = true;
    const load = (): void =>
      void api.computerUse().then(
        (r) => alive && setScreen(r.hosts.find((h) => h.hostId === hostId)?.screen),
        (e: Error) => console.warn('[screen-control] status failed', e.message),
      );
    load();
    const timer = poll ? setInterval(load, POLL_MS) : undefined;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [hostId, poll]);
  return screen;
}

function turnOnComputerUse(): void {
  if (useSettingsStore.getState().data?.preferences.experimentalComputerUse === true) return;
  void useSettingsStore
    .getState()
    .updatePreferences({ experimentalComputerUse: true })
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
  const { seq } = entry;
  const approved = resolved === 'approve' && !entry.permissionCancelled;
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId).trim());
  const callRunning = useChatStore(
    (s) =>
      approved &&
      seq !== undefined &&
      isRunning(s.chats[chatId]) &&
      runningScreenCall(loggedOf(s.timelines[chatId] ?? NO_TIMELINE).filter((e) => e.seq > seq)) !==
        undefined,
  );
  const screen = useHostScreen(hostId, callRunning);
  const blocked = screen?.blocked;
  const waiting =
    callRunning &&
    blocked !== undefined &&
    screen?.active === true &&
    screen.chatId === chatId &&
    screen.actionLabel?.startsWith('Waiting for') === true;
  const where = hostName || 'this computer';
  const run = (verb: 'permission' | 'stop', call: () => Promise<{ error?: string }>): void =>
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
    note = `Lets the agent use apps, mouse and keyboard.${blocked?.canOpenSettings ? ` You allow it once on ${where}.` : ''}`;
  } else if (waiting && blocked) {
    chip = <StateChip tone="warn">Waiting for {where}</StateChip>;
    note = blocked.canOpenSettings
      ? `On ${where}: ${screenPermissionSteps(blocked.label)}`
      : `Someone at ${where} has to allow ${blocked.label}.`;
  } else if (approved) {
    chip = <StateChip tone="ok">{callRunning ? 'Ready' : 'Approved'}</StateChip>;
    note = callRunning ? 'The agent is carrying on.' : undefined;
  } else {
    chip = <StateChip tone="quiet">Denied</StateChip>;
  }

  return (
    <Group
      testID={resolved && !waiting ? 'permission-resolved' : 'permission'}
      style={{ marginBottom: space.sm }}
    >
      <Row
        title={`Screen control on ${where}`}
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
            onPress={() => run('stop', () => api.stopComputerUse(hostId))}
          />
        </>
      ) : null}
    </Group>
  );
}
