// The signing secrets of an account's webhook addresses, locked in
// `<account folder>/webhook-secrets.json` under the account's secrets key, so
// they move and back up with the account and a copy of the folder holds none.
// The address files carry them in plain only while an older release may still
// have to read them: until a later start has read the locked copy back, and, on
// a Linux service install, until the installer's open check has passed.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { WebhookAddress } from '@patch/wire/jobs';
import { obtainKey, type AccountKeyStore } from '../../secrets-key/index.js';
import { decrypt, encrypt } from '../../secrets-key/crypto.js';

export const ADDRESS_SECRETS_FILE = 'webhook-secrets.json';

export type HeldSecrets = Pick<WebhookAddress, 'secret' | 'previousSecret'>;

const Held = WebhookAddress.pick({ secret: true, previousSecret: true });

/** The secrets an address carries, or undefined for one with none. */
export function heldBy({ secret, previousSecret }: WebhookAddress): HeldSecrets | undefined {
  if (secret === undefined && previousSecret === undefined) return undefined;
  return {
    ...(secret !== undefined ? { secret } : {}),
    ...(previousSecret !== undefined ? { previousSecret } : {}),
  };
}

export class AddressSecrets {
  /** Why the locked secrets cannot be read or written, when they cannot. */
  problem: string | undefined;
  private readonly path: string;
  private readonly held = new Map<string, HeldSecrets>();
  private key: Buffer | undefined;
  /** An earlier start made the file and this one read it, and nothing can put an older release back. */
  private readonly proven: boolean;
  /** Addresses whose plain copy this start found to differ: kept until a later start reads it back. */
  private readonly unproven = new Set<string>();

  constructor(
    private readonly dir: string,
    private readonly keyStore: () => AccountKeyStore,
    keepPlain: boolean,
  ) {
    this.path = join(dir, ADDRESS_SECRETS_FILE);
    const existed = existsSync(this.path);
    if (existed) {
      try {
        const text = decrypt(this.lockKey(), readFileSync(this.path, 'utf8'), this.path);
        for (const [id, value] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
          this.held.set(id, Held.parse(value));
        }
      } catch (err) {
        this.problem = `The webhook secrets can't be read: ${(err as Error).message}`;
      }
    }
    this.proven = existed && this.problem === undefined && !keepPlain;
  }

  /**
   * An address as its file holds it, joined with its secrets. A plain copy in
   * the file wins and is locked again: only an older release writes one that
   * differs. `rewrite` says the file still carries a copy that can now go.
   */
  join(file: WebhookAddress): { address: WebhookAddress; rewrite: boolean } {
    const plain = heldBy(file);
    if (!plain) return { address: { ...file, ...this.held.get(file.id) }, rewrite: false };
    if (this.problem !== undefined) return { address: file, rewrite: false };
    if (!isDeepStrictEqual(this.held.get(file.id), plain)) {
      this.unproven.add(file.id);
      try {
        this.set(file.id, plain);
      } catch (err) {
        // The plain copy stays where it is, unchanged, and the store says why.
        this.problem = `The webhook secrets can't be locked: ${(err as Error).message}`;
      }
      return { address: file, rewrite: false };
    }
    return { address: file, rewrite: this.proven };
  }

  /** What an address's file says: without its secrets once their locked copy is proven. */
  strip(address: WebhookAddress): WebhookAddress {
    if (!this.proven || this.unproven.has(address.id)) return address;
    const { secret: _secret, previousSecret: _previous, ...rest } = address;
    return rest;
  }

  /** Lock `secrets` for an address, or drop what it had. */
  set(id: string, secrets: HeldSecrets | undefined): void {
    if (isDeepStrictEqual(this.held.get(id), secrets)) return;
    if (this.problem !== undefined) throw new Error(this.problem);
    const next = new Map(this.held);
    if (secrets) next.set(id, secrets);
    else next.delete(id);
    const tmp = `${this.path}.tmp-${process.pid}`;
    const sealed = encrypt(this.lockKey(), JSON.stringify(Object.fromEntries(next)));
    writeFileSync(tmp, sealed, { mode: 0o600, flush: true });
    renameSync(tmp, this.path);
    if (secrets) this.held.set(id, secrets);
    else this.held.delete(id);
  }

  private lockKey(): Buffer {
    this.key ??= obtainKey(this.keyStore(), this.dir);
    return this.key;
  }
}
