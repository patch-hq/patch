import React from 'react';
import { View } from 'react-native';
import { requestCard, requestView } from '@patch/wire';
import {
  answerPermission,
  askedOf,
  CardTexts,
  useAllShown,
  type ChatEventEntry,
} from '@patch/client';
import { space } from '../../../lib/theme';
import { Group } from '../../ui/Group';
import { Row } from '../../ui/Row';
import { CardDetails } from '../CardDetails';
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
  const { allShown, onText } = useAllShown();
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
        requestId={requestId}
        onAnswer={
          requestId
            ? (answer, what) => void answerPermission({ chatId, requestId, what }, answer)
            : undefined
        }
      />
    );
  }
  const kind = requestCard(askedOf(entry));
  if (kind === 'question') return <QuestionPermission chatId={chatId} entry={entry} />;
  if (kind === 'screen') return <ScreenControlPermission chatId={chatId} entry={entry} />;
  const { tool, about, details } = requestView(askedOf(entry), {
    answered: resolved !== undefined,
  });
  return (
    <Group
      testID={resolved ? 'permission-resolved' : 'permission'}
      style={{ marginBottom: space.sm }}
    >
      <View>
        <Row
          title={`Permission needed: ${tool}`}
          subtitle={about}
          right={
            resolved ? (
              <PermissionOutcome chatId={chatId} entry={entry} resolved={resolved} />
            ) : undefined
          }
        />
        {details.length > 0 ? (
          <View style={{ paddingBottom: space.md }}>
            <CardTexts value={onText}>
              <CardDetails details={details} />
            </CardTexts>
          </View>
        ) : null}
      </View>
      {resolved ? null : <PermissionOptions chatId={chatId} entry={entry} allShown={allShown} />}
    </Group>
  );
}
