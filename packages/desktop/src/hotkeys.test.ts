import { test } from 'node:test';
import assert from 'node:assert/strict';

import { patchHotkeys } from '@patch/wire';
import { globalHotkeys } from './hotkeys';

test('the shortcuts the app registers are the ones a host keeps agents off', () => {
  const changed = { PATCH_GLOBAL_HOTKEY: 'Alt+N', PATCH_GLOBAL_CALL_HOTKEY: 'Alt+C' };
  for (const env of [{}, changed]) {
    assert.deepEqual(Object.values(globalHotkeys(env)), patchHotkeys(env));
  }
});
