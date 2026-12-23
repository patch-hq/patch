// The provider keys this host may use (spec/02 § Provider keys).
//
// Every paid service the host calls — hosted voice, Groq, Deepgram, Anthropic
// and the rest of Settings → Connected services — is called with the ACCOUNT's
// key. The server holds the keys and tells every host which exist. A host asks
// for a value as it uses it and forgets it once nothing has used it for
// `KEEP_IDLE_MS`, so a call does not ask for every sentence it speaks. A host
// has no key file and reads no environment variable for a provider, so a key set
// or revoked in Settings applies at once.
//
// A value never leaves this module except to the provider it belongs to.

import { PROVIDER_KEYS, type ProviderKeyId } from '@patch/wire';
import type { HeldKey } from './audio/keySource.js';
import type { Credential, CredentialUse } from './credentialBroker.js';

/** How long after its last use a key stays in memory. */
export const KEEP_IDLE_MS = 2 * 60_000;

export type FetchProviderKey = (id: ProviderKeyId, use: CredentialUse) => Promise<Credential>;

interface Entry {
  value: Promise<string>;
  timer?: ReturnType<typeof setTimeout>;
}

export class ProviderKeyStore {
  private revs = new Map<ProviderKeyId, string>();
  private workspace: string | undefined;
  private readonly inUse = new Map<ProviderKeyId, Entry>();
  private readonly listeners = new Set<() => void>();

  constructor(private fetch?: FetchProviderKey) {}

  /** The broker is built after the store; handed over once. */
  attach(fetch: FetchProviderKey): void {
    this.fetch = fetch;
  }

  /** The key for `id`, or undefined when the account has none. */
  async get(id: ProviderKeyId, purpose = 'voice'): Promise<string | undefined> {
    if (!this.revs.has(id)) return undefined;
    let entry = this.inUse.get(id);
    if (!entry) {
      if (!this.fetch) throw new Error('ProviderKeyStore used before attach()');
      const asked: Entry = { value: this.fetch(id, { purpose }).then((c) => c.value) };
      entry = asked;
      this.inUse.set(id, asked);
      asked.value.catch(() => {
        if (this.inUse.get(id) === asked) this.forget(id);
      });
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.forget(id), KEEP_IDLE_MS);
    entry.timer.unref?.();
    return entry.value;
  }

  /** The key for `id` as a voice engine takes it. */
  source(id: ProviderKeyId): HeldKey {
    return { has: () => this.has(id), read: () => this.get(id) };
  }

  /** Changes when the key for `id` does. */
  keyRev(id: ProviderKeyId): string | undefined {
    return this.revs.get(id);
  }

  /** The workspace an organisation-level Anthropic key's requests are made in, if one is set. */
  anthropicWorkspace(): string | undefined {
    return this.workspace;
  }

  /** Whether the account has a key for `id`. */
  has(id: ProviderKeyId): boolean {
    return this.revs.has(id);
  }

  /** Which keys the account has, never a value. */
  held(): Record<ProviderKeyId, boolean> {
    return Object.fromEntries(PROVIDER_KEYS.map(({ id }) => [id, this.has(id)])) as Record<
      ProviderKeyId,
      boolean
    >;
  }

  /** Which keys exist, from a settings snapshot. A changed or removed key is forgotten at once. */
  replaceAll(next: readonly { id: string; rev: string }[], anthropicWorkspace?: string): void {
    const revs = new Map(next.map((k) => [k.id as ProviderKeyId, k.rev]));
    const same =
      revs.size === this.revs.size &&
      [...revs].every(([id, rev]) => this.revs.get(id) === rev) &&
      anthropicWorkspace === this.workspace;
    if (same) return;
    for (const id of this.inUse.keys()) {
      if (revs.get(id) !== this.revs.get(id)) this.forget(id);
    }
    this.revs = revs;
    this.workspace = anthropicWorkspace;
    for (const fn of this.listeners) fn();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private forget(id: ProviderKeyId): void {
    clearTimeout(this.inUse.get(id)?.timer);
    this.inUse.delete(id);
  }
}
