import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MessageBoxOptions } from 'electron';
import { ifConfirmed } from './local-host-confirm';

function answering(response: number) {
  const asked: MessageBoxOptions[] = [];
  return {
    asked,
    show: async (options: MessageBoxOptions) => {
      asked.push(options);
      return { response };
    },
  };
}

for (const action of ['install', 'restart'] as const) {
  test(`${action} runs only after the person agrees`, async () => {
    const dialog = answering(0);
    assert.equal(await ifConfirmed(action, dialog.show, async () => 'ran', 'no'), 'ran');
    assert.match(dialog.asked[0]!.message, new RegExp(action, 'i'));
  });

  test(`cancelling ${action} runs nothing, and Cancel is the default`, async () => {
    const dialog = answering(1);
    let ran = false;
    const answer = await ifConfirmed(
      action,
      dialog.show,
      async () => {
        ran = true;
        return 'ran';
      },
      'no',
    );
    assert.equal(answer, 'no');
    assert.equal(ran, false);
    const { buttons, defaultId, cancelId } = dialog.asked[0]!;
    assert.equal(buttons![defaultId!], 'Cancel');
    assert.equal(cancelId, defaultId);
  });
}
