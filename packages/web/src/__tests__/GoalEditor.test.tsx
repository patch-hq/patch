// The goal editor (spec/04 § Goals): the layout over the wire's reducer. The rules
// (what is valid) are the wire's and are tested there; these check the editor puts them on screen and sends what was edited.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { GoalEditorForm } from '../components/goal/GoalEditorForm.js';
import { goalSetOf } from '@patch/client/testing';

afterEach(cleanup);

function renderForm(over: Partial<Parameters<typeof GoalEditorForm>[0]> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <GoalEditorForm
      source={null}
      confirmLabel="Set goal"
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...over}
    />,
  );
  return { onConfirm, onCancel };
}

describe('GoalEditor', () => {
  it('starts with one card: a title, an offer of judge instructions and no checklist', () => {
    renderForm();
    expect(screen.getAllByTestId('goal-card')).toHaveLength(1);
    expect(screen.queryByTestId('goal-remove')).toBeNull();
    expect(screen.queryByTestId('goal-instructions')).toBeNull();
    fireEvent.click(screen.getByTestId('goal-add-instructions'));
    expect(screen.getByTestId('goal-instructions')).toHaveValue('');
    expect(screen.queryByTestId('goal-item')).toBeNull();
  });

  it('cannot be confirmed until the goal has a title', () => {
    renderForm();
    expect(screen.getByTestId('goal-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('goal-text'), { target: { value: '  ' } });
    expect(screen.getByTestId('goal-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('goal-text'), { target: { value: 'Ship it' } });
    expect(screen.getByTestId('goal-confirm')).toBeEnabled();
  });

  it('prefills a new goal with the given text', () => {
    renderForm({ text: 'Get it built' });
    expect(screen.getByTestId('goal-text')).toHaveValue('Get it built');
  });

  it('confirms the title trimmed, with the instructions and the items given', () => {
    const { onConfirm } = renderForm({ text: ' Release ' });
    fireEvent.click(screen.getByTestId('goal-add-instructions'));
    fireEvent.change(screen.getByTestId('goal-instructions'), { target: { value: 'Be strict' } });
    fireEvent.click(screen.getByTestId('goal-add-item'));
    fireEvent.change(screen.getByTestId('goal-item'), { target: { value: 'Notes written' } });
    fireEvent.click(screen.getByTestId('goal-add-item'));
    expect(screen.getAllByTestId('goal-item')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('goal-confirm'));
    const [{ goals }] = onConfirm.mock.calls[0]!;
    expect(goals[0]).toMatchObject({ title: 'Release', instructions: 'Be strict' });
    expect(goals[0].items).toEqual([expect.objectContaining({ text: 'Notes written' })]);
  });

  it('+ Add goal makes numbered cards, each removable', () => {
    renderForm({ text: 'First' });
    fireEvent.click(screen.getByTestId('goal-add'));
    const cards = screen.getAllByTestId('goal-card');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText('1')).toBeInTheDocument();
    expect(within(cards[1]!).getByText('2')).toBeInTheDocument();
    fireEvent.click(within(cards[1]!).getByTestId('goal-remove'));
    expect(screen.getAllByTestId('goal-card')).toHaveLength(1);
  });

  it('opens on an existing set with its goals', () => {
    renderForm({ source: goalSetOf('Ship it'), confirmLabel: 'Save' });
    expect(screen.getByTestId('goal-text')).toHaveValue('Ship it');
    expect(screen.getByTestId('goal-confirm')).toHaveTextContent('Save');
  });

  it('Cancel calls back without confirming', () => {
    const { onConfirm, onCancel } = renderForm({ text: 'Ship it' });
    fireEvent.click(screen.getByTestId('goal-cancel'));
    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('has no Draft from chat button without a chat to draft from', () => {
    renderForm();
    expect(screen.queryByTestId('goal-draft')).toBeNull();
  });

  it('Draft from chat fills the goal text and confirms nothing', async () => {
    const draft = vi.spyOn(api, 'draftGoal').mockResolvedValue({ goal: 'Finish the refactor' });
    const { onConfirm } = renderForm({ draftChatId: 'c1' });
    fireEvent.click(screen.getByTestId('goal-draft'));
    await waitFor(() => expect(screen.getByTestId('goal-text')).toHaveValue('Finish the refactor'));
    expect(draft).toHaveBeenCalledWith('c1');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('a failed draft leaves the text alone and says so', async () => {
    vi.spyOn(api, 'draftGoal').mockRejectedValue(new Error('nope'));
    renderForm({ draftChatId: 'c1', text: 'Mine' });
    fireEvent.click(screen.getByTestId('goal-draft'));
    await waitFor(() =>
      expect(useUiStore.getState().errors.filter((e) => e.level === 'error')).toHaveLength(1),
    );
    expect(screen.getByTestId('goal-text')).toHaveValue('Mine');
  });
});
