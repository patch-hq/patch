// React 19 only lets `act` flush updates when the environment says it is a test one.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A dictation outlives the composer that started it, and a composer that mounts
// for its chat takes it over — so one left running by an earlier test would be
// picked up by the next test's composer. Each test starts with none.
import { beforeEach } from 'vitest';
import { useDictationSessionStore } from '../../src/stores/dictationSessionStore';

beforeEach(() => {
  useDictationSessionStore.getState()._reset();
});
