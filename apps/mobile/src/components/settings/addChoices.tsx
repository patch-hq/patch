// The ways to add an account to each provider (spec/10 § Signing in). A choice
// draws its own form under the provider's card; the provider says which
// choices it has and the card does the rest.

import React from 'react';
import { View } from 'react-native';
import type { AcpAgentConfig } from '@patch/wire';
import { api } from '../../api/rest';
import { space } from '../../lib/theme';
import { ChatGPTSignInFlow, ClaudeSignInFlow } from './SignInFlows';
import { TextEntry } from './accountRows';
import { BedrockForm } from './bedrock';
import { writeShared } from './sharedWrite';
import { SettingsButton } from './ui';

export interface AddChoice {
  id: string;
  label: string;
  /** Drawn under the card while the choice is open; `onDone` closes it. */
  Form: (props: { onDone: () => void }) => React.ReactElement;
}

const keyChoice = (
  id: string,
  label: string,
  placeholder: string,
  add: (key: string) => Promise<boolean>,
): AddChoice => ({
  id,
  label,
  Form: ({ onDone }) => (
    <TextEntry
      testID={`add-${id}`}
      label={label}
      placeholder={placeholder}
      submitLabel="Add"
      secure
      save={add}
      onDone={onDone}
    />
  ),
});

/** A sign-in flow with the Cancel that closes it. */
const signInChoice = (
  id: string,
  label: string,
  Flow: (props: { onDone: () => void }) => React.ReactElement,
): AddChoice => ({
  id,
  label,
  Form: ({ onDone }) => (
    <View style={{ gap: space.sm }} testID={`add-${id}-form`}>
      <Flow onDone={onDone} />
      <SettingsButton testID={`add-${id}-cancel`} label="Cancel" variant="quiet" onPress={onDone} />
    </View>
  ),
});

export const claudeChoices: AddChoice[] = [
  signInChoice('claude-subscription', 'Claude subscription', ClaudeSignInFlow),
  keyChoice('claude-api-key', 'Anthropic API key', 'sk-ant-api03-…', (apiKey) =>
    writeShared('Add API key', () => api.addAccount('claude-code', { apiKey })),
  ),
  {
    id: 'bedrock',
    label: 'Amazon Bedrock',
    Form: ({ onDone }) => <BedrockForm onDone={onDone} />,
  },
];

export const chatgptChoices: AddChoice[] = [
  signInChoice('chatgpt-subscription', 'ChatGPT subscription', ChatGPTSignInFlow),
  keyChoice('chatgpt-api-key', 'OpenAI API key', 'sk-…', (apiKey) =>
    writeShared('Add API key', () => api.addAccount('codex', { apiKey })),
  ),
];

export const acpChoices = (agent: AcpAgentConfig): AddChoice[] => [
  keyChoice(`acp-${agent.id}`, `${agent.label} API key`, 'Paste API key', (key) =>
    writeShared(`${agent.label} account`, () => api.addAcpAccount(agent.id, key)),
  ),
];
