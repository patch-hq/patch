// The credential this host dials the server with, and the proof that it is this host's to use
// (spec/10 § Renewal). The server answers a proved hello with a fresh one as it ages.

import type { Logger } from 'pino';
import { signHostProof, signRequest, type HostProof } from '@patch/auth';
import { DEVICE_PROOF_HEADER } from '@patch/wire';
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
  readonly proof = (): HostProof | undefined => this.signed(signHostProof);

  /** What an HTTP call to the server carries to show it is from this host. */
  readonly headers = (): Record<string, string> => {
    const proof = this.signed(signRequest);
    return {
      authorization: `Bearer ${this.key}`,
      ...(proof === undefined ? {} : { [DEVICE_PROOF_HEADER]: proof }),
    };
  };

  private signed<T>(sign: (credential: string, privateKey: string) => T): T | undefined {
    try {
      const identity = readHostIdentity(this.patchHome);
      return identity && sign(this.key, identity.privateKey);
    } catch (err) {
      this.logger.error(
        { err },
        'host identity unreadable: it cannot show its credential is its own',
      );
      return undefined;
    }
  }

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
