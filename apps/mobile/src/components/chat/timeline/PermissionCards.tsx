import React from 'react';
import { ASK_USER_QUESTION } from '@patch/wire';
import { answerPermission, type ChatEventEntry } from '@patch/client';
import { space } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { SensitiveCard } from '../SensitiveCard';
import { PermissionOptions } from './PermissionOptions';
import { PermissionOutcome } from './PermissionOutcome';
import { QuestionPermission } from './QuestionPermission';
import { ScreenControlPermission } from './ScreenControlPermission';

/** A permission request: one shell naming the tool, with the body its state calls for. A resolved request is history with no options. */
export function PermissionItem({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): React.ReactElement {
  if (entry.tool === ASK_USER_QUESTION) return <QuestionPermission chatId={chatId} entry={entry} />;
  if (entry.tool === 'Screen control') {
    return <ScreenControlPermission chatId={chatId} entry={entry} />;
  }
  const resolved = entry.permissionResolved;
  const { requestId, permissionSensitive: card } = entry;
  if (card) {
    return resolved ? (
      <SensitiveCard
        card={card}
        outcome={<PermissionOutcome chatId={chatId} entry={entry} resolved={resolved} />}
      />
    ) : (
      <SensitiveCard
        card={card}
        onAnswer={
          requestId ? (answer) => answerPermission({ chatId, requestId }, answer) : undefined
        }
      />
    );
  }
  return (
    <Group
      testID={resolved ? 'permission-resolved' : 'permission'}
      style={{ marginBottom: space.sm }}
    >
      <Row
        title={`Permission needed: ${entry.tool}`}
        subtitle={entry.permissionDescription}
        right={
          resolved ? (
            <PermissionOutcome chatId={chatId} entry={entry} resolved={resolved} />
          ) : undefined
        }
      />
      {resolved ? null : <PermissionOptions chatId={chatId} entry={entry} />}
    </Group>
  );
}
