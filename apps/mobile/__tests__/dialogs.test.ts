// The app's system dialogs: one wording for a failure, one shape for a destructive question.

import { lastFailure } from './helpers/errorTitle';
import { describe, it, expect, vi } from 'vitest';
import { confirm, confirmDestructive, inform, reportFailure } from '../src/lib/dialogs';
import { __getLastAlert } from './stubs/react-native';
import { lastFailure } from './helpers/errorTitle';

const __pressAlertButton = (text: string): void =>
  __getLastAlert()
    ?.buttons?.find((b) => b.text === text)
    ?.onPress?.();

describe('reportFailure', () => {
  it('raises a "<Verb> failed" toast carrying the error message', () => {
    reportFailure('revoke', new Error('nope'));
    expect(lastFailure()).toEqual({ title: 'Revoke failed', message: 'nope' });
  });

  it('takes a plain string as the message', () => {
    reportFailure('rename', 'A host name cannot be empty.');
    expect(lastFailure()).toEqual({
      title: 'Rename failed',
      message: 'A host name cannot be empty.',
    });
  });
});

describe('inform', () => {
  it('shows a title and message with no choice', () => {
    inform('Check the form', 'Name is required');
    expect(__getLastAlert()).toMatchObject({
      title: 'Check the form',
      message: 'Name is required',
    });
  });
});

describe('confirmDestructive', () => {
  it('runs onConfirm only from the destructive button', async () => {
    const onConfirm = vi.fn();
    confirmDestructive({ title: 'Delete?', action: 'Delete', onConfirm });
    expect(onConfirm).not.toHaveBeenCalled();
    __pressAlertButton('Cancel');
    expect(onConfirm).not.toHaveBeenCalled();
    confirmDestructive({ title: 'Delete?', action: 'Delete', onConfirm });
    __pressAlertButton('Delete');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('names the way back when Cancel would be unclear', () => {
    confirmDestructive({
      title: 'Discard?',
      action: 'Discard',
      cancel: 'Keep editing',
      onConfirm: vi.fn(),
    });
    expect(__getLastAlert()?.buttons?.map((b) => b.text)).toEqual(['Keep editing', 'Discard']);
  });
});

describe('confirm', () => {
  it('resolves true on the action and false on cancel', async () => {
    const yes = confirm('Archive 3 chats?', 'Archive');
    __pressAlertButton('Archive');
    expect(await yes).toBe(true);
    const no = confirm('Archive 3 chats?', 'Archive');
    __pressAlertButton('Cancel');
    expect(await no).toBe(false);
  });
});
