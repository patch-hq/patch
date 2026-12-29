import type { JSX } from 'react';
import type { SensitiveCard as Card } from '@patch/wire';
import { answerPermission, type ChatEventEntry, type PermissionAnswer } from '@patch/client';
import { SensitiveCard } from '../../components/SensitiveCard.js';
import { PermissionOutcome } from './PermissionOutcome.js';

/** A sensitive action's card in the transcript. It never takes focus: its number keys work once it is selected. */
export function SensitivePermission({
  chatId,
  entry,
  card,
}: {
  chatId: string;
  entry: ChatEventEntry;
  card: Card;
}): JSX.Element {
  const { requestId, permissionResolved: resolved } = entry;
  const onAnswer =
    requestId === undefined || resolved
      ? undefined
      : (answer: PermissionAnswer) =>
          answerPermission({ chatId, requestId, what: card.title }, answer);
  function onKeyDown(e: React.KeyboardEvent): void {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const answers = e.currentTarget.querySelectorAll<HTMLElement>('.permission-buttons button');
    const picked = answers[Number(e.key) - 1];
    if (!picked) return;
    e.preventDefault();
    picked.click();
  }
  return (
    <div
      className={`permission permission-sensitive${resolved ? ` resolved resolved-${resolved}` : ''}`}
      data-testid="permission"
      data-seq={entry.seq}
      data-resolved={resolved}
      tabIndex={resolved ? -1 : 0}
      onKeyDown={onKeyDown}
      role="group"
      aria-label={card.title}
    >
      <SensitiveCard card={card} keys requestId={requestId ?? ''} onAnswer={onAnswer} />
      {resolved ? <PermissionOutcome entry={entry} /> : null}
    </div>
  );
}
