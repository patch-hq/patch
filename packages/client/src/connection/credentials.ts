import {
  SESSION_EXPIRED,
  cannotRenewDetail,
  errorCopy,
  verdictOfClose,
  verdictOfFrame,
  type CredentialVerdict,
} from '@patch/wire';
import { connectionPlatform } from '../platform.js';
import { SERVER_TOO_OLD } from './frames.js';

/** What the server decided about this surface's credential, from a frame or from the close code, and what to do about it. */
export class Credentials {
  private frame: CredentialVerdict | null = null;
  private renewing = false;

  constructor(
    private readonly link: {
      isClosed(): boolean;
      end(): void;
      reconnecting(): void;
      redialNow(): void;
      redialLater(): void;
      serverTooOld(): void;
    },
  ) {}

  /** An `auth.revoked` / `auth.expired` frame: it states the verdict before the close that follows it. */
  fromFrame(event: Parameters<typeof verdictOfFrame>[0]): void {
    const verdict = verdictOfFrame(event);
    if (verdict?.kind === 'refused') this.refused(verdict.reason);
    else this.frame = verdict;
  }

  /** The socket closed. True when the close was a credential matter and has been dealt with. */
  atClose(code: number, reason: string): boolean {
    const verdict = this.frame ?? verdictOfClose(code, reason);
    this.frame = null;
    if (verdict?.kind === 'refused') {
      this.refused(verdict.reason);
      return true;
    }
    if (verdict?.kind === 'expired') {
      this.renewAndRedial();
      return true;
    }
    if (verdict?.kind === 'server too old') {
      const platform = connectionPlatform();
      console.error(
        `[patch] credential expired; the server speaks protocol ${verdict.protocol} and cannot renew it`,
      );
      platform.report.error(errorCopy.title('serverTooOld'), {
        detail: cannotRenewDetail(platform.surfaceNoun),
        condition: SERVER_TOO_OLD,
      });
      this.link.serverTooOld();
    }
    return false;
  }

  refused(reason: string): void {
    this.link.end();
    connectionPlatform().credential.refused(reason, { neverLinked: false });
  }

  /** The credential ran out: renew it with the device key and dial again; the pairing stays. */
  private renewAndRedial(): void {
    this.link.reconnecting();
    if (this.renewing) return;
    this.renewing = true;
    void connectionPlatform()
      .credential.renew()
      .then((outcome) => {
        if (this.link.isClosed()) return;
        if (outcome.kind === 'renewed') return this.link.redialNow();
        if (outcome.kind === 'refused') {
          console.warn('[patch] credential renewal refused:', outcome.reason);
          return this.refused(SESSION_EXPIRED);
        }
        console.warn('[patch] credential renewal failed, trying again:', outcome.reason);
        this.link.redialLater();
      })
      .finally(() => {
        this.renewing = false;
      });
  }
}
