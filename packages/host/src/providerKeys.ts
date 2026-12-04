// The provider keys this host uses (spec/02 § Provider keys).
//
// Every paid service the host calls — hosted voice, Groq, Deepgram, Anthropic
// and the rest of Settings → Connected services — is called with the ACCOUNT's
// key. The server holds the keys, encrypted, and sends them to every host in
// each settings snapshot (spec/01 § Settings, spec/10 § Provider keys). This
// store is only the latest snapshot's keys, in memory. A host has no key file
// and reads no environment variable for a provider: any host can run any engine
// the account has a key for, and a key set or revoked in Settings applies to the
// next session everywhere.
//
// Everything that uses a key reads it through `get()` at the moment it opens a
// session or sends a request. A host that restarts while the server is away
// holds no keys until it hears from the server again, and says so (a session
// that needs one is refused naming the key); it never guesses a different key.
//
// A value never leaves this module except to the provider it belongs to.

import { PROVIDER_KEYS, type ProviderKeyId } from '@patch/wire';

export class ProviderKeyStore {
  private keys: Partial<Record<ProviderKeyId, string>> = {};
  private workspace: string | undefined;
  private readonly listeners = new Set<() => void>();

  /** The account's key for `id`, or undefined when the account holds none. */
  get(id: ProviderKeyId): string | undefined {
    return this.keys[id];
  }

  /** The workspace an organisation-level Anthropic key's requests are made in, if one is set. */
  anthropicWorkspace(): string | undefined {
    return this.workspace;
  }

  has(id: ProviderKeyId): boolean {
    return this.keys[id] !== undefined;
  }

  /** Which keys are held, never a value. */
  held(): Record<ProviderKeyId, boolean> {
    return Object.fromEntries(PROVIDER_KEYS.map(({ id }) => [id, this.has(id)])) as Record<
      ProviderKeyId,
      boolean
    >;
  }

  /** Replace the keys with the ones from a settings snapshot. */
  replaceAll(next: Partial<Record<ProviderKeyId, string>>, anthropicWorkspace?: string): void {
    const same =
      Object.keys(next).length === Object.keys(this.keys).length &&
      (Object.keys(next) as ProviderKeyId[]).every((id) => this.keys[id] === next[id]) &&
      anthropicWorkspace === this.workspace;
    if (same) return;
    this.keys = { ...next };
    this.workspace = anthropicWorkspace;
    for (const fn of this.listeners) fn();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
