// A request that has been settled (spec/14 § Main chat panel), drawn as a decision's record: `Permission` and the title,
// how it ended and when, why nothing ran or the reason given, and what the agent was sent folded under it.

import React from 'react';
import { Text } from 'react-native';
import { router, type Href } from 'expo-router';
import { type RequestRecord } from '@patch/client';
import type { SettingGroup } from '@patch/wire/access';
import { compactTime } from '../../../lib/compactTime';
import { fonts, space, useTheme } from '../../../lib/theme';
import { ContextDisclosure } from '../../ContextDisclosure';
import { AGENT_ACCESS_HREF } from '../decisions/RequestCard';
import { RecordFrame } from './DecisionRecordCard';

export function RequestRecordCard({
  record,
  undo,
}: {
  record: RequestRecord;
  /** Takes the chat's level off the group. */
  undo: (group: SettingGroup) => void;
}): React.ReactElement {
  const colors = useTheme();
  const { action } = record;
  const body = { color: colors.ink2, fontSize: 15, lineHeight: 22, fontFamily: fonts.body };
  return (
    <RecordFrame kind={record.kind} title={record.title}>
      <Text testID="request-record-outcome" style={{ ...body, color: colors.ink }}>
        {record.at === undefined ? record.outcome : `${record.outcome} · ${compactTime(record.at)}`}
        {action ? (
          <Text
            testID="request-record-action"
            accessibilityRole="link"
            onPress={() =>
              action.kind === 'undo'
                ? undo(action.group)
                : router.push(action.level === 'job' ? ('/jobs' as Href) : AGENT_ACCESS_HREF)
            }
            style={{ color: colors.leaf, paddingVertical: space.sm }}
          >
            {` · ${action.kind === 'undo' ? 'Undo' : 'Change'}`}
          </Text>
        ) : null}
      </Text>
      {record.note ? (
        <Text testID="request-record-note" style={body}>
          {record.note}
        </Text>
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
