// The ways to add an account to each provider (spec/10 § Signing in, spec/14 §
// Credit sources). A choice draws its own form in the provider's card; the
// provider says which choices it has and the card does the rest.

import type { JSX } from 'react';
import { useState } from 'react';
import type { AcpAgentConfig } from '@patch/wire';
import { api } from '../../api/rest.js';
import { ChatGPTSignIn } from '../../components/ChatGPTSignIn.js';
import { ClaudeSignIn } from '../../components/ClaudeSignIn.js';
import { useUiStore } from '../../stores/uiStore.js';
import { addBedrock, BedrockForm } from './BedrockForm.js';
import { writeShared } from './sharedWrite.js';

export interface AddChoice {
  id: string;
  label: string;
  /** Drawn in the card while the choice is open; `onDone` closes it. */
  Form: (props: { onDone: () => void }) => JSX.Element;
}

/** A write-only key field that adds an account when submitted. */
function KeyForm({
  label,
  placeholder,
  testid,
  add,
  onDone,
}: {
  label: string;
  placeholder: string;
  testid: string;
  add: (key: string) => Promise<boolean>;
  onDone: () => void;
}): JSX.Element {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="set-row set-inline"
      data-testid={`${testid}-form`}
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void add(key.trim()).then((ok) => {
          setBusy(false);
          if (ok) onDone();
        });
      }}
    >
      <input
        type="password"
        className="set-grow"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={placeholder}
        data-testid={`${testid}-input`}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        autoFocus
      />
      <button
        type="button"
        className="btn btn-ghost"
        data-testid={`${testid}-cancel`}
        onClick={onDone}
      >
        Cancel
      </button>
      <button
        type="submit"
        className="btn btn-primary"
        data-testid={`${testid}-save`}
        disabled={busy || key.trim() === ''}
      >
        {busy ? 'Checking…' : 'Add'}
      </button>
    </form>
  );
}

const CancelRow = ({ onDone }: { onDone: () => void }): JSX.Element => (
  <button type="button" className="btn btn-ghost" data-testid="add-cancel" onClick={onDone}>
    Cancel
  </button>
);

export const claudeChoices: AddChoice[] = [
  {
    id: 'subscription',
    label: 'Claude subscription',
    Form: ({ onDone }) => (
      <div className="set-row set-inline" data-testid="add-claude-subscription-form">
        <ClaudeSignIn onDone={onDone} />
        <CancelRow onDone={onDone} />
      </div>
    ),
  },
  {
    id: 'api-key',
    label: 'Anthropic API key',
    Form: ({ onDone }) => (
      <KeyForm
        label="Anthropic API key"
        placeholder="sk-ant-api03-…"
        testid="add-claude-api-key"
        add={(apiKey) =>
          writeShared('add API key', () => api.addAccount('claude-code', { apiKey }))
        }
        onDone={onDone}
      />
    ),
  },
  {
    id: 'bedrock',
    label: 'Amazon Bedrock',
    Form: ({ onDone }) => <BedrockForm onSubmit={addBedrock} onCancel={onDone} />,
  },
];

export const chatgptChoices: AddChoice[] = [
  {
    id: 'sign-in',
    label: 'ChatGPT subscription',
    Form: ({ onDone }) => (
      <div className="set-row set-inline" data-testid="add-chatgpt-form">
        <ChatGPTSignIn onDone={onDone} />
        <CancelRow onDone={onDone} />
      </div>
    ),
  },
  {
    id: 'api-key',
    label: 'OpenAI API key',
    Form: ({ onDone }) => (
      <KeyForm
        label="OpenAI API key"
        placeholder="sk-…"
        testid="add-chatgpt-api-key"
        add={(apiKey) => writeShared('add API key', () => api.addAccount('codex', { apiKey }))}
        onDone={onDone}
      />
    ),
  },
];

export const acpChoices = (agent: AcpAgentConfig): AddChoice[] => [
  {
    id: 'api-key',
    label: `${agent.label} API key`,
    Form: ({ onDone }) => (
      <KeyForm
        label={`${agent.label} API key`}
        placeholder="Paste API key"
        testid={`add-acp-${agent.id}`}
        add={(key) => writeShared(`${agent.label} account`, () => api.addAcpAccount(agent.id, key))}
        onDone={onDone}
      />
    ),
  },
];

/** The welcome step's Claude card: sign in in the browser, or add an API key. */
export function WelcomeClaudeControls(): JSX.Element {
  const ui = useUiStore.getState();
  return (
    <ClaudeSignIn
      primary
      apiKey={
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="claude-add-api-key"
          onClick={() =>
            void (async () => {
              const key = await ui.prompt({
                title: 'Add an Anthropic API key',
                placeholder: 'sk-ant-api03-…',
                confirmLabel: 'Add',
              });
              if (key === null || key.trim() === '') return;
              await writeShared('add API key', () =>
                api.addAccount('claude-code', { apiKey: key.trim() }),
              );
            })()
          }
        >
          Add API key
        </button>
      }
    />
  );
}

/** The welcome step's ChatGPT card: a device sign-in, or an API key. */
export function AddChatGPTAccount(): JSX.Element {
  return (
    <div className="set-add-bar start stack" data-testid="add-chatgpt-account">
      <ChatGPTSignIn
        apiKey={
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="chatgpt-add-api-key"
            onClick={() =>
              void (async () => {
                const key = await useUiStore.getState().prompt({
                  title: 'Add an OpenAI API key',
                  placeholder: 'sk-…',
                  confirmLabel: 'Add',
                });
                if (key === null || key.trim() === '') return;
                await writeShared('add API key', () =>
                  api.addAccount('codex', { apiKey: key.trim() }),
                );
              })()
            }
          >
            Add API key
          </button>
        }
      />
    </div>
  );
}
