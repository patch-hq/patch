// The credential this host dials the server with, and the proof that it is this host's to use
// (spec/10 § Renewal). The server answers a proved hello with a fresh one as it ages.

import type { Logger } from 'pino';
import { signHostProof, type HostProof } from '@patch/auth';
import { readHostIdentity } from './identity.js';
import { writeDaemonKey } from './registration.js';

export class ServerCredential {
  constructor(
    private readonly patchHome: string,
    private key: string,
    private readonly logger: Logger,
  ) {}

  /** The credential now: read it for each use, as the server replaces it. */
  readonly current = (): string => this.key;

  /** This host's signature over its credential, or undefined on a host registered before hosts had a key. */
  readonly proof = (): HostProof | undefined => {
    try {
      const identity = readHostIdentity(this.patchHome);
      return identity && signHostProof(this.key, identity.privateKey);
    } catch (err) {
      this.logger.error({ err }, 'host identity unreadable: its credential will not be renewed');
      return undefined;
    }
  };

  /** Take the credential the server issued. One that cannot be saved is not used, so the saved one stays good. */
  replace(key: string): void {
    try {
      writeDaemonKey(this.patchHome, key);
      this.key = key;
    } catch (err) {
      this.logger.error({ err }, 'could not save the renewed host credential; keeping the last');
    }
  }
}
