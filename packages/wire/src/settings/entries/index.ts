import { satisfiesEntries } from './check.js';
import { ADVANCED_ENTRIES } from './advanced.js';
import { AGENT_ENTRIES } from './agents.js';
import { APP_ENTRIES } from './app.js';
import { SETUP_ENTRIES } from './setup.js';
import { VOICE_ENTRIES } from './voice.js';

/** Every row on every page, by id. The id is also the row's testid. */
export const SETTINGS = satisfiesEntries({
  ...SETUP_ENTRIES,
  ...AGENT_ENTRIES,
  ...VOICE_ENTRIES,
  ...ADVANCED_ENTRIES,
  ...APP_ENTRIES,
});
