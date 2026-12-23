// Installing and restarting this computer's host run native code, so the person
// agrees in a dialog first (spec/05 § Calls from a page into the app). The words
// are fixed here: nothing the page sends appears in them.

import type { MessageBoxOptions } from 'electron';

const QUESTIONS = {
  install: {
    button: 'Install Host',
    message: 'Install the Patch host on this computer?',
    detail:
      'It starts at login, runs chats on this computer and keeps running when Patch is closed. It replaces any Patch host already installed.',
  },
  restart: {
    button: 'Restart Host',
    message: 'Restart the Patch host on this computer?',
    detail: 'Work running on it now is interrupted.',
  },
};

/** Run `act` if the person agrees to `action`; otherwise answer `cancelled`. */
export async function ifConfirmed<T>(
  action: keyof typeof QUESTIONS,
  show: (options: MessageBoxOptions) => Promise<{ response: number }>,
  act: () => Promise<T>,
  cancelled: T,
): Promise<T> {
  const { button, message, detail } = QUESTIONS[action];
  const { response } = await show({
    type: 'question',
    buttons: [button, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message,
    detail,
  });
  return response === 0 ? act() : cancelled;
}
