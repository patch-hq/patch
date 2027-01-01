// A request that has been settled (spec/14 § Main chat panel), drawn as a decision's record: `Permission` and the title,
// how it ended and when, why nothing ran or the reason given, and what the agent was sent folded under it.

import React from 'react';
import { Text } from 'react-native';
import { router, type Href } from 'expo-router';
import {
  RECORD_KIND,
  requestRecord,
  useChatLevels,
  useChatStore,
  useHostName,
  useScreenWait,
  type ChatEventEntry,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { isSettingGroup } from '@patch/wire/access';
import { compactTime } from '../../../lib/compactTime';
import { sendScreen } from '../../../lib/screenDrive';
import { fonts, space, typography, useTheme } from '../../../lib/theme';
import { useUiStore } from '../../../stores/uiStore';
import { ContextDisclosure } from '../../ContextDisclosure';
import { AGENT_ACCESS_HREF } from '../decisions/RequestCard';
import { RecordFrame } from './DecisionRecordCard';

function Action({
  testID,
  label,
  onPress,
}: {
  testID: string;
  label: string;
  onPress: () => void;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Text
      testID={testID}
      accessibilityRole="link"
      onPress={onPress}
      style={{ color: colors.leaf, paddingVertical: space.sm }}
    >
      {` · ${label}`}
    </Text>
  );
}

// Only a chat-level record reads the server's levels, so a long chat does not fetch once per record.
function Undoable({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement | null {
  const { inForce, undo } = useChatLevels(chatId, entry.permissionLevel);
  const action = requestRecord(entry, inForce)?.action;
  if (action?.kind !== 'undo' || !isSettingGroup(action.group)) return null;
  return (
    <Action testID="request-record-undo" label="Undo" onPress={() => void undo(action.group)} />
  );
}

// A screen request that was allowed can still wait on the computer's own permission.
function ScreenWaitNote({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement | null {
  const colors = useTheme();
  const id = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const name = useHostName(id);
  const wait = useScreenWait(chatId, entry, { id, name }, sendScreen);
  if (!wait?.note) return null;
  const { openAgain, cancel } = wait;
  return (
    <Text testID="screen-control-note" style={{ ...typography.meta, color: colors.ink2 }}>
      {wait.note}
      {openAgain ? (
        <Action
          testID="screen-control-open-again"
          label="Open again"
          onPress={() =>
            void openAgain().catch((e: unknown) =>
              useUiStore
                .getState()
                .pushError(errorCopy.failed('permission'), { detail: e as Error }),
            )
          }
        />
      ) : null}
      {cancel ? <Action testID="screen-control-cancel" label="Cancel" onPress={cancel} /> : null}
    </Text>
  );
}

export function RequestRecordCard({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement | null {
  const colors = useTheme();
  const record = requestRecord(entry);
  if (!record) return null;
  const { action } = record;
  const body = { color: colors.ink2, ...typography.body, lineHeight: 22, fontFamily: fonts.body };
  return (
    <RecordFrame kind={RECORD_KIND} title={record.title}>
      <Text testID="request-record-outcome" style={{ ...body, color: colors.ink }}>
        {record.at === undefined ? record.outcome : `${record.outcome} · ${compactTime(record.at)}`}
        {action?.kind === 'change' ? (
          <Action
            testID="request-record-change"
            label="Change"
            onPress={() =>
              router.push(action.level === 'job' ? ('/jobs' as Href) : AGENT_ACCESS_HREF)
            }
          />
        ) : action === undefined && entry.permissionLevel === 'chat' ? (
          <Undoable chatId={chatId} entry={entry} />
        ) : null}
      </Text>
      {record.note ? (
        <Text testID="request-record-note" style={body}>
          {record.note}
        </Text>
      ) : null}
      {entry.permissionAccess?.group === 'screen' ? (
        <ScreenWaitNote chatId={chatId} entry={entry} />
      ) : null}
      {record.sent ? (
        <ContextDisclosure
          testID="decision-record-received"
          summary="What the agent received"
          text={record.sent}
        />
      ) : null}
    </RecordFrame>
  );
}
