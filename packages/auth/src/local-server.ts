// How the server on a machine shows the desktop app there that it is that server, and not something else that took
// its port: it holds the local-admin secret, which the app reads for itself.

import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

/** What the holder of `localSecret` answers to `challenge`, which the asker made up for this one question. */
export const localServerProof = (localSecret: string, challenge: string): string =>
  bytesToHex(hmac(sha256, localSecret, `patch-local-server\n${challenge}`));
