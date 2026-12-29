import type { JSX } from 'react';
import { useInboxEmptyLines } from '@patch/client';

/** The Inbox with no cards: what is known to be nothing, and which hosts cannot say. */
export function InboxEmpty(): JSX.Element {
  return (
    <div className="inbox-empty" data-testid="inbox-empty">
      {useInboxEmptyLines().map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}
