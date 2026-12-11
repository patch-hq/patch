// A model pick shows "Switching to …" at the transcript tail until the next user message is sent.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, hasText, actSync } from './testUtils/render';
import { ModelSwitchRule } from '../src/components/chat/timeline/ModelSwitchRule';
import { useChatStore } from '../src/stores/chatStore';
import { useModelSwitchStore } from '../src/stores/modelSwitchStore';

const rule = (r: ReturnType<typeof renderRN>) => queryHost(r.root, byTestId('model-switch-rule'));

function sendUserMessage(): void {
  useChatStore.setState((s) => ({
    timelines: {
      ...s.timelines,
      c: [
        ...(s.timelines['c'] ?? []),
        { kind: 'message', role: 'user', content: 'hi', seq: 1 } as never,
      ],
    },
  }));
}

describe('ModelSwitchRule', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useModelSwitchStore.setState({ marks: {} });
  });

  it('shows the pick until the next message is sent, then clears', () => {
    const r = renderRN(<ModelSwitchRule chatId="c" />);
    expect(rule(r)).toBeNull();
    actSync(() =>
      useModelSwitchStore.getState().choose('c', 'claude-opus-5-5', 'claude-sonnet-5-5', 0),
    );
    expect(hasText(findHost(r.root, byTestId('model-switch-rule')), 'Switching to')).toBe(true);
    actSync(sendUserMessage);
    expect(rule(r)).toBeNull();
    expect(useModelSwitchStore.getState().marks['c']).toBeUndefined();
  });

  it('choosing the original model again cancels the mark', () => {
    const { choose } = useModelSwitchStore.getState();
    choose('c', 'claude-opus-5-5', 'claude-sonnet-5-5', 0);
    choose('c', 'claude-opus-5-5', 'claude-opus-5-5', 0);
    expect(useModelSwitchStore.getState().marks['c']).toBeUndefined();
  });
});
