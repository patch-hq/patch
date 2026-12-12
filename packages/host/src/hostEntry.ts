// The entry of the bundled program (host.mjs). It notes the start for the update watchdog
// before anything heavy loads, so a build that dies while loading still shows as a start that
// never became ready. index.ts is the host itself and is the entry when run from source.

import { patchHomeFrom } from './config.js';
import { SELF_CHECK_FLAG } from './processFlags.js';
import { recordStart } from './update/probation.js';
import { VERSION } from './version.js';

if (!process.argv.includes(SELF_CHECK_FLAG)) {
  recordStart(patchHomeFrom(process.env), VERSION, (m) => console.error(m));
}
await import('./index.js');
