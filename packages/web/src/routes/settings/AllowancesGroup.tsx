import type { JSX } from 'react';
import { useAllowances } from '@patch/client';
import { deriveChatTitle } from '../../lib/chatTitle.js';
import { Group, Row } from './ui.js';

/** What the person always allowed, chat by chat. Not there at all while nothing is. */
export function AllowancesGroup(): JSX.Element | null {
  const { rows, error, remove } = useAllowances();
  if (error === null && rows.length === 0) return null;
  return (
    <Group label="Always allowed" testid="sensitive-allowances">
      {error ? (
        <p className="set-error" role="alert">
          {error.message}
        </p>
      ) : null}
      {rows.map((r) => (
        <Row
          key={`${r.chatId}/${r.area}`}
          title={deriveChatTitle(r.chat)}
          sub={r.label}
          testid="allowance-row"
        >
          <button
            type="button"
            className="btn"
            aria-label={`Remove ${r.label} from ${deriveChatTitle(r.chat)}`}
            onClick={() => void remove(r)}
          >
            Remove
          </button>
        </Row>
      ))}
    </Group>
  );
}
