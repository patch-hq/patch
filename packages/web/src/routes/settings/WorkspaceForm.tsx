// The one field of an Anthropic key that needs a workspace: its ID, pasted from the Claude Console.

import type { JSX } from 'react';
import { useState } from 'react';

export function WorkspaceForm(props: {
  testid: string;
  initial: string;
  disabled: boolean;
  onSave: (workspaceId: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const { testid, disabled } = props;
  const [draft, setDraft] = useState(props.initial);
  return (
    <form
      className="set-inline"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim() !== '') props.onSave(draft.trim());
      }}
    >
      <input
        type="text"
        className="set-grow"
        autoComplete="off"
        spellCheck={false}
        aria-label="Anthropic workspace ID"
        placeholder="wrkspc_…"
        data-testid={`${testid}-input`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        autoFocus
      />
      <button
        type="button"
        className="btn btn-ghost"
        data-testid={`${testid}-cancel`}
        onClick={props.onCancel}
      >
        Cancel
      </button>
      <button
        type="submit"
        className="btn btn-primary"
        data-testid={`${testid}-save`}
        disabled={disabled || draft.trim() === ''}
      >
        Save
      </button>
    </form>
  );
}
