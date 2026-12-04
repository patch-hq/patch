// A model switch lands on the next turn, so until a message is sent the
// transcript ends in a "Switching to …" rule.

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { ModelSwitchRule } from '../components/ModelSwitchRule.js';
import { useChatStore } from '../stores/chatStore.js';
import { useModelSwitchStore } from '../stores/modelSwitchStore.js';

beforeEach(() => {
  useChatStore.getState()._reset();
  useModelSwitchStore.setState({ marks: {} });
});
afterEach(() => cleanup());

describe('ModelSwitchRule', () => {
  it('shows after a switch and goes when the next message is sent', () => {
    render(<ModelSwitchRule chatId="c" />);
    expect(screen.queryByTestId('model-switch-rule')).toBeNull();
    act(() =>
      useModelSwitchStore.getState().choose('c', 'claude-opus-5-5', 'claude-sonnet-5-5', 0),
    );
    expect(screen.getByTestId('model-switch-rule').textContent).toContain('Switching to');
    act(() =>
      useChatStore.setState((s) => ({
        timelines: {
          ...s.timelines,
          c: [{ kind: 'message', role: 'user', seq: 1, content: 'hi' }] as never,
        },
      })),
    );
    expect(screen.queryByTestId('model-switch-rule')).toBeNull();
    expect(useModelSwitchStore.getState().marks['c']).toBeUndefined();
  });

  it('cancels when the original model is chosen again', () => {
    const { choose } = useModelSwitchStore.getState();
    act(() => choose('c', 'a', 'b', 0));
    act(() => choose('c', 'a', 'a', 0));
    expect(useModelSwitchStore.getState().marks['c']).toBeUndefined();
  });
});
