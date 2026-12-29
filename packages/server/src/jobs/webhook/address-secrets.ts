// The signing secrets of an account's webhook addresses, locked in
// `<account folder>/webhook-secrets.json` under the account's secrets key, so
// they move and back up with the account and a copy of the folder holds none.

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
  /** Why the locked secrets cannot be read, when they cannot. */
  problem: string | undefined;
  private readonly path: string;
  private held = new Map<string, HeldSecrets>();
  private key: Buffer | undefined;

  constructor(
    private readonly dir: string,
    private readonly keyStore: () => AccountKeyStore,
  ) {
    this.path = join(dir, ADDRESS_SECRETS_FILE);
    if (existsSync(this.path)) {
      try {
        this.held = this.read();
      } catch (err) {
        this.problem = `The webhook secrets can't be read: ${(err as Error).message}`;
      }
    }
  }

  get(id: string): HeldSecrets | undefined {
    return this.held.get(id);
  }

  /** Lock `secrets` for an address, or drop what it had. Throws unless the file then reads back so. */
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
    const kept = this.read();
    if (!isDeepStrictEqual(kept, next))
      throw new Error(`${this.path} did not read back as it was written`);
    this.held = kept;
  }

  private read(): Map<string, HeldSecrets> {
    const text = decrypt(this.lockKey(), readFileSync(this.path, 'utf8'), this.path);
    const all = Object.entries(JSON.parse(text) as Record<string, unknown>);
    return new Map(all.map(([id, value]) => [id, Held.parse(value)]));
  }

  private lockKey(): Buffer {
    this.key ??= obtainKey(this.keyStore(), this.dir);
    return this.key;
  }
}
