// Addresses: where a sender posts, and how a request is shown to be genuine
// (spec/08 § Addresses). One small file each at `<dataDir>/addresses/<id>.json`.
//
// An address is owned by the account and listened on by any number of jobs.
// The store only holds addresses; which jobs use one, and when an address with
// no jobs left goes, is the job store's to decide.

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { Job } from '../types.js';
import {
  WebhookAddress,
  type WebhookAddressView,
  type WebhookAddressPatch,
  type WebhookCheck,
  type WebhookHandshake,
} from '@patch/wire/jobs';

/** An address id is part of a URL and of file names: never a path. */
export const ADDRESS_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export class InvalidAddressIdError extends Error {
  constructor(id: string) {
    super(`invalid address id: ${JSON.stringify(id.slice(0, 80))}`);
    this.name = 'InvalidAddressIdError';
  }
}

export function assertValidAddressId(id: string): void {
  if (!ADDRESS_ID_REGEX.test(id)) throw new InvalidAddressIdError(id);
}

export interface NewAddress {
  id: string;
  name: string;
  preset?: string | undefined;
  secret?: string | undefined;
  check: WebhookCheck;
  handshake?: WebhookHandshake | undefined;
}

export class AddressStore {
  private readonly dir: string;
  private readonly cache = new Map<string, WebhookAddress>();

  constructor(
    dataDir: string,
    private readonly logger: Logger,
    private readonly nowMs: () => number,
  ) {
    this.dir = join(dataDir, 'addresses');
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      const path = join(this.dir, name);
      try {
        const parsed = WebhookAddress.safeParse(JSON.parse(readFileSync(path, 'utf8')));
        if (!parsed.success) {
          this.logger.error(
            { path, issues: parsed.error.issues },
            'address: schema rejection, skipping',
          );
          continue;
        }
        this.cache.set(parsed.data.id, parsed.data);
      } catch (err) {
        this.logger.error(
          { path, err: (err as Error).message },
          'address: malformed JSON, skipping',
        );
      }
    }
  }

  list(): WebhookAddress[] {
    return [...this.cache.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): WebhookAddress | null {
    return this.cache.get(id) ?? null;
  }

  create(input: NewAddress): WebhookAddress {
    assertValidAddressId(input.id);
    if (this.cache.has(input.id)) throw new Error(`address exists: ${input.id}`);
    const now = this.nowMs();
    const address: WebhookAddress = {
      id: input.id,
      name: input.name,
      ...(input.preset !== undefined ? { preset: input.preset } : {}),
      ...(input.secret !== undefined ? { secret: input.secret } : {}),
      check: input.check,
      ...(input.handshake !== undefined ? { handshake: input.handshake } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.write(address);
    this.cache.set(address.id, address);
    return address;
  }

  patch(id: string, patch: WebhookAddressPatch): WebhookAddress {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`address not found: ${id}`);
    const next: WebhookAddress = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.check !== undefined ? { check: patch.check } : {}),
      updatedAt: this.nowMs(),
    };
    // `null` removes an optional setting; omitted leaves it.
    if (patch.preset === null) delete next.preset;
    else if (patch.preset !== undefined) next.preset = patch.preset;
    if (patch.secret === null) delete next.secret;
    else if (patch.secret !== undefined) next.secret = patch.secret;
    if (patch.handshake === null) delete next.handshake;
    else if (patch.handshake !== undefined) next.handshake = patch.handshake;
    this.write(next);
    this.cache.set(id, next);
    return next;
  }

  delete(id: string): boolean {
    if (!this.cache.delete(id)) return false;
    assertValidAddressId(id);
    const path = join(this.dir, `${id}.json`);
    if (existsSync(path)) rmSync(path);
    return true;
  }

  private write(address: WebhookAddress): void {
    assertValidAddressId(address.id);
    const path = join(this.dir, `${address.id}.json`);
    const tmp = `${path}.tmp-${process.pid}-${this.nowMs()}`;
    writeFileSync(tmp, JSON.stringify(address, null, 2), 'utf8');
    const fd = openSync(tmp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  }
}

/** What webhook ingress and the routes need to know about addresses; the job store answers it. */
export interface AddressBook {
  listAddresses(): WebhookAddressView[];
  getAddress(id: string): WebhookAddressView | null;
  jobsOnAddress(id: string): Job[];
  patchAddress(id: string, patch: WebhookAddressPatch): WebhookAddressView;
}
