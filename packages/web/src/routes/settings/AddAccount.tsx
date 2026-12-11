// The one "Add account" button under a provider's card. The provider says what
// can be added; one choice is started straight away, several are offered in a
// small menu. The chosen form is drawn in the card, so the button steps aside.

import type { JSX, ReactNode } from 'react';
import { ActionMenu } from './ActionMenu.js';
import type { AddChoice } from './addChoices.js';

export function AddAccount({
  providerKey,
  choices,
  open,
}: {
  providerKey: string;
  choices: AddChoice[];
  /** Draw this form in the card. */
  open: (form: ReactNode) => void;
}): JSX.Element {
  const start = (choice: AddChoice): void => open(<choice.Form onDone={() => open(null)} />);
  const only = choices.length === 1 ? choices[0] : undefined;
  return (
    <div className="set-inline set-add-bar start">
      {only ? (
        <button
          type="button"
          className="set-btn"
          data-testid={`add-account-${providerKey}`}
          onClick={() => start(only)}
        >
          Add account
        </button>
      ) : (
        <ActionMenu
          testid={`add-account-${providerKey}`}
          className="set-btn"
          items={choices.map((c) => ({
            label: c.label,
            testid: `add-account-${providerKey}-${c.id}`,
            onSelect: () => start(c),
          }))}
        >
          Add account
        </ActionMenu>
      )}
    </div>
  );
}
