// The chat's standing "Needs you" card, on the composer: what the agent declared
// it is blocked on (`patch_ask_human`, or a goal item that needs the user), one
// item per line. Typing a reply in the composer answers it. It is read straight
// off the chat's row, so it goes the moment the ask is resolved.

import type { JSX } from 'react';
import { goalSetOpen, goalTitle } from '@patch/wire';
import { useChatStore } from '../stores/chatStore.js';
import { isAskOutstanding, pressAskDone, pressAskReject } from '../lib/askDone.js';
import { ActionText } from './AskHumanCard.js';

export function NeedsYouBar({ chatId }: { chatId: string }): JSX.Element | null {
  const row = useChatStore((s) => s.chats[chatId]);
  if (!row || !isAskOutstanding(row) || !row.statusSummary) return null;
  const lines = row.statusItems?.length ? row.statusItems : [row.statusSummary];
  const set = row.goalSet;
  const asking = set && goalSetOpen(set) && set.phase === 'needs_you' ? set : null;
  return (
    <div className="needs-you-wrap">
      <div
        className="ny needs-you-bar"
        data-testid="needs-you-bar"
        role="group"
        aria-label="needs you"
      >
        <div className="ny-head">
          <span>Needs you</span>
          {asking && (
            <span className="src">
              Goal: {goalTitle(asking.goals[Math.min(asking.current, asking.goals.length - 1)]!)}
            </span>
          )}
        </div>
        <ul className="g-list" data-testid="needs-you-text">
          {lines.map((line, i) => (
            <li key={i} className="ask">
              <span className="m">○</span>
              <span>
                <ActionText text={line} />
              </span>
            </li>
          ))}
        </ul>
        <div className="ny-actions">
          <span className="sp" />
          <button
            type="button"
            className="b"
            data-testid="needs-you-reject"
            onClick={() => pressAskReject(chatId)}
          >
            Reject
          </button>
          <button
            type="button"
            className="b pri"
            data-testid="needs-you-done"
            onClick={() => pressAskDone(chatId)}
          >
            I&rsquo;ve done it
          </button>
        </div>
      </div>
    </div>
  );
}
