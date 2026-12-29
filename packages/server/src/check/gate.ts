import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import type { CheckChallenge, CheckError, CheckProof, CheckRefusal, ScreenMode } from '@patch/wire';
import { Challenges } from './challenges.js';
import type { CheckDevices, DeviceRow, NewKey } from './devices.js';
import { messageOf, type Subject } from './subject.js';
import { assertionHolds, passkeyChallenge, registrationHolds, signedBy } from './verify.js';
import { CHECK_WORDS } from './words.js';

export interface GateDeps {
  now: () => number;
  accountId: () => string | undefined;
  /** The account's Computer use switch. */
  computerUseOn: () => boolean;
  /** The last Screen control mode of every registered computer; undefined for one that has not reported. */
  hostModes: () => (ScreenMode | undefined)[];
  labelOf: (surfaceId: string) => string;
  devices: CheckDevices;
  log: Pick<Logger, 'warn'>;
}

export type Checked = 'ok' | CheckRefusal;

/** The one place that decides whether an approval needs the device's check, and verifies it (spec/10 § Device check). */
export class CheckGate {
  private readonly challenges: Challenges;

  constructor(private readonly deps: GateDeps) {
    this.challenges = new Challenges(deps.now);
  }

  required(): boolean {
    return this.deps.computerUseOn() && this.deps.hostModes().some((mode) => mode !== 'disabled');
  }

  challenge(surfaceId: string, subject: Subject): CheckChallenge {
    const issued = this.challenges.issue(surfaceId);
    const message = messageOf({ accountId: this.accountId(), ...issued }, subject);
    return {
      id: issued.id,
      message,
      expiresAt: issued.expiresAt,
      webauthn: {
        challenge: passkeyChallenge(message),
        userId: createHash('sha256').update(`${this.accountId()}:${surfaceId}`).digest('base64url'),
        userName: this.deps.labelOf(surfaceId),
      },
    };
  }

  /** Whether `proof` is this device's check of exactly this subject. A device that has never been set up and may be first is set up by it. */
  async verify(
    surfaceId: string,
    subject: Subject,
    proof: CheckProof | undefined,
  ): Promise<Checked> {
    const { devices } = this.deps;
    if (devices.broken) return this.refuse('check_unreadable');
    if (proof === undefined)
      return this.refuse('check_required', this.challenge(surfaceId, subject));
    const message = this.messageFor(surfaceId, subject, proof.id);
    if (message === undefined) {
      return this.refuse('check_failed', this.challenge(surfaceId, subject), 'no such challenge');
    }
    const row = devices.get(surfaceId);
    if (row) {
      const reason = await this.holds(row, message, proof);
      return reason === undefined
        ? 'ok'
        : this.refuse('check_failed', this.challenge(surfaceId, subject), reason);
    }
    if (devices.setUp) return this.refuse('check_unknown_device');
    const key = await this.proveNew(message, proof);
    if ('reason' in key) {
      return this.refuse('check_failed', this.challenge(surfaceId, subject), key.reason);
    }
    const first = devices.first({
      ...key,
      surfaceId,
      label: this.deps.labelOf(surfaceId),
      addedAt: this.deps.now(),
    } as DeviceRow);
    return first ? 'ok' : this.refuse('check_unknown_device');
  }

  /** A device that is not set up proves it holds a key, to ask to be allowed. */
  async join(surfaceId: string, proof: CheckProof): Promise<NewKey | CheckRefusal> {
    const { devices } = this.deps;
    if (devices.broken) return this.refuse('check_unreadable');
    const subject: Subject = { for: 'join', value: {} };
    const message = this.messageFor(surfaceId, subject, proof.id);
    if (message === undefined || !devices.setUp || devices.get(surfaceId)) {
      return this.refuse('check_failed', undefined, 'this device cannot ask');
    }
    const key = await this.proveNew(message, proof);
    return 'reason' in key ? this.refuse('check_failed', undefined, key.reason) : key;
  }

  /** After the reset nothing asked before it can be proved. */
  forget(): void {
    this.challenges.clear();
  }

  private accountId(): string {
    const id = this.deps.accountId();
    if (id === undefined) throw new Error('there is no account to check for');
    return id;
  }

  private messageFor(surfaceId: string, subject: Subject, id: string): string | undefined {
    const taken = this.challenges.take(id, surfaceId);
    return taken && messageOf({ accountId: this.accountId(), ...taken }, subject);
  }

  private async holds(
    row: DeviceRow,
    message: string,
    proof: CheckProof,
  ): Promise<string | undefined> {
    if (proof.kind !== row.kind) return 'this device checks another way';
    if (row.kind === 'webauthn') {
      if (!('assertion' in proof)) return 'no assertion';
      const result = await assertionHolds(row, proof.assertion, passkeyChallenge(message));
      if ('reason' in result) return result.reason;
      this.deps.devices.setCounter(row.surfaceId, result.counter);
      return undefined;
    }
    if (!('signature' in proof)) return 'no signature';
    return signedBy(row, message, proof.signature) ? undefined : 'the signature does not match';
  }

  private async proveNew(message: string, proof: CheckProof): Promise<NewKey | { reason: string }> {
    if (proof.kind === 'webauthn') {
      return 'registration' in proof
        ? registrationHolds(proof.registration, passkeyChallenge(message))
        : { reason: 'no registration' };
    }
    if (!('signature' in proof) || proof.publicKey === undefined) return { reason: 'no key' };
    const key = { kind: proof.kind, publicKey: proof.publicKey };
    return signedBy(key, message, proof.signature)
      ? key
      : { reason: 'the signature does not match' };
  }

  private refuse(error: CheckError, challenge?: CheckChallenge, reason?: string): CheckRefusal {
    if (reason !== undefined) this.deps.log.warn({ error, reason }, 'a device check was refused');
    return { error, message: CHECK_WORDS[error], ...(challenge ? { challenge } : {}) };
  }
}
