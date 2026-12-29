// This server, reachable through a relay (spec/10 § Relay). Holds the server's
// relay identity — the key a pairing code pins and the channel it names — and
// the host half of the tunnel (`@patch/relay/host`), which ends each device's
// encrypted session on this server's own loopback address.
//
// Off unless a relay address is configured: a server with a public address has
// no use for one.

import {
  channelFor,
  claimPairSlot,
  fromBase64Url,
  generateServerIdentity,
  identityFromSecret,
  toBase64Url,
  type ServerIdentity,
} from '@patch/relay';
import { RelayHost, type RelayHostLogger, type RelayHostStatus } from '@patch/relay/host';
import type { PairingRelay } from '@patch/wire';
import {
  onSignIn,
  RELAY_DEVICE_HEADER,
  RELAY_MARKER,
  RELAY_PRE_SIGN_IN_BYTES,
  RELAY_SIGN_IN_DEADLINE_MS,
} from './edge/index.js';
import type { SealedStore } from './sealed-store.js';
import { RELAY_KEY } from './server-secrets.js';

export interface RelayServiceOptions {
  secrets: SealedStore;
  /** The relay's `ws(s)://` address. */
  url: string;
  logger?: RelayHostLogger;
}

/** The server's relay identity, made the first time it is asked for; a sealed value that is not a key is an error. */
export function loadIdentity(secrets: SealedStore): ServerIdentity {
  const secretKey = fromBase64Url(
    secrets.getOrCreate(RELAY_KEY, () => toBase64Url(generateServerIdentity().secretKey)),
  );
  if (secretKey.length !== 32) {
    throw new Error(
      `the sealed "${RELAY_KEY}" is not a relay key (${secretKey.length} bytes, need 32)`,
    );
  }
  return identityFromSecret(secretKey);
}

export class RelayService {
  private readonly identity: ServerIdentity;
  private host: RelayHost | null = null;
  private unlisten: (() => void) | null = null;

  constructor(private readonly opts: RelayServiceOptions) {
    if (!/^wss?:\/\//.test(opts.url)) {
      throw new Error(`PATCH_RELAY_URL must be a ws:// or wss:// address, got ${opts.url}`);
    }
    this.identity = loadIdentity(opts.secrets);
  }

  /** What a pairing code carries so a device can reach, and recognise, this server. */
  info(): PairingRelay {
    return {
      url: this.opts.url.replace(/\/+$/, ''),
      channel: channelFor(this.identity.publicKey),
      serverKey: toBase64Url(this.identity.publicKey),
    };
  }

  /** Hold a pairing-code slot at the relay, so a device that types the code can find this server (spec/10 § Surface linking). */
  claimSlot(slot: string, expiresAt: number): Promise<void> {
    return claimPairSlot(this.opts.url, this.identity, slot, expiresAt);
  }

  status(): RelayHostStatus {
    return this.host?.status() ?? { connected: false, sessions: 0, lastError: null };
  }

  /** Begin holding the channel. `target` is where this server listens, as this host reaches it. */
  start(target: string): void {
    if (this.host) return;
    const host = new RelayHost({
      relayUrl: this.opts.url,
      identity: this.identity,
      target,
      relayedHeader: RELAY_MARKER,
      deviceHeader: RELAY_DEVICE_HEADER,
      limits: {
        signInMs: RELAY_SIGN_IN_DEADLINE_MS,
        preSignInBufferedBytes: RELAY_PRE_SIGN_IN_BYTES,
      },
      ...(this.opts.logger ? { logger: this.opts.logger } : {}),
    });
    this.unlisten = onSignIn((device) => host.signedIn(device));
    this.host = host;
    host.start();
  }

  stop(): void {
    this.unlisten?.();
    this.unlisten = null;
    this.host?.stop();
    this.host = null;
  }
}

/**
 * Holds pairing-code slots for a server reached at a public address, with no
 * relay channel of its own (spec/10 § Short pairing code). It only uses the
 * relay's slot directory, signed with the same relay key; it never dials in.
 */
export class DirectSlotClaimer {
  private identity: ServerIdentity | null = null;

  constructor(
    private readonly secrets: SealedStore,
    private readonly directoryUrl: string,
    private readonly publicUrl: () => string,
  ) {
    if (!/^wss?:\/\//.test(directoryUrl)) {
      throw new Error(
        `The pairing-code directory must be a ws:// or wss:// address, got ${directoryUrl}`,
      );
    }
  }

  claim(slot: string, expiresAt: number): Promise<void> {
    const server = this.publicUrl().replace(/\/+$/, '');
    // The key is made the first time a code is asked for, not for every server at start.
    this.identity ??= loadIdentity(this.secrets);
    return claimPairSlot(this.directoryUrl, this.identity, slot, expiresAt, fetch, server);
  }
}
