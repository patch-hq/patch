import React from 'react';
import { View } from 'react-native';
import type { ChatEventEntry } from '../../../stores/chatStore';
import { LineRow } from './LineRow';
import { CallReplyCard } from './AgentCards';

/** One thing the chat says that is neither message nor reply. */
export function SystemLine({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): React.ReactElement {
  const line = entry.line!;
  return line.type === 'call_reply' ? (
    <CallReplyCard reply={line} />
  ) : (
    <LineRow entry={entry} line={line} chatId={chatId} />
  );
}

/** A run of lines, drawn as one group: 4px between, 16px around. */
export function SystemLines({
  entries,
  chatId,
}: {
  entries: readonly ChatEventEntry[];
  chatId: string;
}): React.ReactElement {
  return (
    <View testID="system-line-group" style={{ gap: 4, marginVertical: 16 }}>
      {entries.map((e) => (
        <SystemLine key={e.key} entry={e} chatId={chatId} />
      ))}
    </View>
  );
}
