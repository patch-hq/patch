import type { JSX } from 'react';
import { inboundOf, type Inbound } from '@patch/wire/rows';
import { subscriptionRefs, useChatSubscriptions } from '../useChatSubscriptions.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';
import { InboundRow } from './InboundRow.js';
import { SystemLines } from './SystemLine.js';

/** A job's fire into the chat: a webhook subscription's delivery when it carries the line of one, else a plain job fire. */
export function JobFire({
  entry,
  chatId,
  notes,
}: {
  entry: ChatEventEntry;
  chatId: string;
  notes: readonly ChatEventEntry[];
}): JSX.Element {
  const subs = subscriptionRefs(useChatSubscriptions(chatId));
  const inbound: Inbound | null = inboundOf(entry, subs);
  return inbound ? (
    <InboundRow inbound={inbound} notes={notes} at={entry.messageAt} />
  ) : (
    <SystemLines entries={[entry]} chatId={chatId} />
  );
}
