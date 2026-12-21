// Inline delegate transcript (spec/15 § Chat detail — Delegate tool row): a subagent's own message
// exchange, read-only, rendered beneath the delegate row inside the parent chat. A subagent is never a
// chat this surface can open the ordinary way (spec/04 § Chats and folders — Subagent). It is read on
// open and again whenever the agent's item in the running list changes.

import React from 'react';
import { View } from 'react-native';
import { useAgent } from '../stores/running';
import { api } from '../api/rest';
import { ChatMarkdown } from './ChatMarkdown';
import { Text } from 'react-native';
import { space, typography, useTheme } from '../lib/theme';
import { Spinner } from './ui/Spinner';

interface DelegateHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

function useDelegateHistory(
  parentId: string,
  delegateId: string,
  version: string,
): { events: DelegateHistoryEvent[]; failed: boolean } {
  const [events, setEvents] = React.useState<DelegateHistoryEvent[]>([]);
  const [failed, setFailed] = React.useState(false);
  const held = React.useRef<DelegateHistoryEvent[]>([]);
  const inFlight = React.useRef(false);
  React.useEffect(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    let cancelled = false;
    const last = held.current.length ? held.current[held.current.length - 1]!.seq : undefined;
    const req =
      last === undefined
        ? api.getDelegateHistory(parentId, delegateId)
        : api.getDelegateHistory(parentId, delegateId, last + 1);
    req
      .then((r) => {
        if (cancelled) return;
        held.current = [...held.current, ...(r.events as unknown as DelegateHistoryEvent[])];
        setEvents(held.current);
        setFailed(false);
      })
      .catch((err: unknown) => {
        console.error('delegate transcript load failed', { parentId, delegateId }, err);
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        inFlight.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [parentId, delegateId, version]);
  return { events, failed };
}

export function DelegateTranscript({
  chatId,
  delegateId,
}: {
  /** The PARENT chat's id — the subagent is never in the chat registry. */
  chatId: string;
  delegateId: string;
}): React.ReactElement {
  const colors = useTheme();
  const agent = useAgent(chatId, delegateId);
  const { events, failed } = useDelegateHistory(
    chatId,
    delegateId,
    `${agent?.status}:${agent?.lastActivityAt}`,
  );

  return (
    <View
      testID="delegate-transcript-stream"
      style={{
        marginTop: space.xs,
        paddingTop: space.sm,
        borderTopWidth: 1,
        borderColor: colors.lineSoft,
      }}
    >
      {failed ? (
        <Text testID="delegate-transcript-error" style={{ ...typography.meta, color: colors.ink3 }}>
          Couldn't load transcript.
        </Text>
      ) : null}
      {events.length === 0 && !failed ? (
        <Spinner color={colors.ink3} size={24} />
      ) : (
        events.map((e) => (
          <View key={e.seq} testID="delegate-transcript-msg" style={{ marginBottom: space.md }}>
            <Text style={{ ...typography.meta, color: colors.ink3, marginBottom: space.xs }}>
              {e.role}
            </Text>
            <ChatMarkdown content={e.content} color={colors.ink} />
          </View>
        ))
      )}
    </View>
  );
}
