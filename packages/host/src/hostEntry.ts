// The entry of the bundled program (host.mjs). Before the rest of the host loads it counts
// this start against the update that brought this build in, so a build that dies while loading
// is still counted, and puts the old version back if it never gets going. index.ts is the host
// itself and is the entry when run from source.

import { patchHomeFrom } from './config.js';
import { SELF_CHECK_FLAG } from './processFlags.js';
import { countStart } from './update/countStart.js';
import { VERSION } from './version.js';

if (
  !process.argv.includes(SELF_CHECK_FLAG) &&
  countStart(patchHomeFrom(process.env), VERSION, (m) => console.error(m)) === 'put-back'
) {
  console.error(`patch host ${VERSION}: never became ready; the previous version is put back`);
  process.exit(1);
}
await import('./index.js');
