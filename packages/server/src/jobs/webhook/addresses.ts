// Addresses: where a sender posts, and how a request is shown to be genuine
// (spec/08 § Addresses). One small file each at `<dataDir>/addresses/<id>.json`.
//
// An address is owned by the account and listened on by any number of jobs.
// The store only holds addresses; which jobs use one, and when an address with
// no jobs left goes, is the job store's to decide.

import { needsPerson } from '@patch/wire';
import type { ChangedBy, OutsideAccess } from '@patch/wire/jobs';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { writeJsonDurable } from '../../account-data.js';
import type { Job, JobTriggerInput } from '../types.js';
import type { Subscription, SubscriptionStore } from './subscriptions.js';
import { heldBy, type AddressSecrets } from './address-secrets.js';
import { DeliveryMemory, type Delivery } from './deliveries.js';
import { HandshakeWindows } from './handshake-windows.js';
import {
  armsHandshake,
  HANDSHAKE_WINDOW_MS,
  WebhookAddress,
  type WebhookAddressView,
  type WebhookGroupView,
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

/** An address that waits for its secret takes it from whoever posts first, so a person has to ask for one. */
export class NeedsPersonError extends Error {
  readonly body = needsPerson('Making a webhook that waits for its secret');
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
  standalone?: boolean | undefined;
  groups?: string[] | undefined;
}

export class AddressStore {
  private readonly dir: string;
  private readonly cache = new Map<string, WebhookAddress>();
  private readonly deliveries: DeliveryMemory;
  private readonly windows: HandshakeWindows;

  constructor(
    dataDir: string,
    private readonly logger: Logger,
    private readonly nowMs: () => number,
    private readonly secrets: AddressSecrets,
  ) {
    this.dir = join(dataDir, 'addresses');
    this.deliveries = new DeliveryMemory(dataDir, logger, nowMs);
    this.windows = new HandshakeWindows(dataDir, logger);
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
    if (secrets.problem !== undefined)
      logger.error({ problem: secrets.problem }, 'address secrets');
    for (const file of this.cache.values()) {
      const until = this.windows.get(file.id);
      // Earlier releases kept the secrets in this file. One found there is the newest, and moves out now.
      const plain = heldBy(file);
      const address = {
        ...file,
        ...(plain ?? secrets.get(file.id)),
        ...(until !== undefined ? { handshakeUntil: until } : {}),
      };
      this.cache.set(address.id, address);
      if (!plain) continue;
      try {
        this.write(address);
      } catch (err) {
        logger.error(
          { id: file.id, err: (err as Error).message },
          'address: its secret stays in plain in its file',
        );
      }
    }
  }

  /** Why this address's secret cannot be had, when it needs one and the locked ones are unreadable. */
  secretProblem(id: string): string | undefined {
    const address = this.cache.get(id);
    if (!address || address.check.type === 'none' || address.secret !== undefined) return undefined;
    return this.secrets.problem;
  }

  list(): WebhookAddress[] {
    return [...this.cache.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): WebhookAddress | null {
    return this.cache.get(id) ?? null;
  }

  create(input: NewAddress, by: ChangedBy = { person: false }): WebhookAddress {
    assertValidAddressId(input.id);
    if (this.cache.has(input.id)) throw new Error(`address exists: ${input.id}`);
    const arms = armsHandshake({ handshake: input.handshake, secret: input.secret });
    if (arms && !by.person && !by.asked) throw new NeedsPersonError();
    const now = this.nowMs();
    const address: WebhookAddress = {
      id: input.id,
      name: input.name,
      ...(input.preset !== undefined ? { preset: input.preset } : {}),
      ...(input.secret !== undefined ? { secret: input.secret } : {}),
      check: input.check,
      ...(input.handshake !== undefined ? { handshake: input.handshake } : {}),
      ...(input.standalone === true ? { standalone: true } : {}),
      ...(input.groups !== undefined && input.groups.length > 0 ? { groups: input.groups } : {}),
      // A new address waiting for its sender to hand over the secret takes it for a while from now.
      ...(arms ? { handshakeUntil: now + HANDSHAKE_WINDOW_MS } : {}),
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
    // A secret set or removed by hand ends a handshake's turn to set it; only `armHandshake` opens one.
    if (patch.secret !== undefined) delete next.handshakeUntil;
    if (patch.handshake === null) delete next.handshake;
    else if (patch.handshake !== undefined) next.handshake = patch.handshake;
    this.write(next);
    this.cache.set(id, next);
    return next;
  }

  /** Keep the address when its last listener goes, as one made on its own is kept. */
  keep(id: string): void {
    const existing = this.cache.get(id);
    if (!existing || existing.standalone === true) return;
    const next: WebhookAddress = { ...existing, standalone: true, updatedAt: this.nowMs() };
    this.write(next);
    this.cache.set(id, next);
  }

  /** The groups an address is in. An empty list removes the field. */
  setGroups(id: string, groups: string[]): WebhookAddress {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`address not found: ${id}`);
    const next: WebhookAddress = { ...existing, updatedAt: this.nowMs() };
    if (groups.length === 0) delete next.groups;
    else next.groups = [...new Set(groups)];
    this.write(next);
    this.cache.set(id, next);
    return next;
  }

  /**
   * A new secret. With `keepOldUntil` the one it replaces keeps working until
   * then (spec/08 § Secret rotation); without, any earlier overlap ends too.
   * A secret saved by a handshake goes through `patch`, which never touches this.
   */
  rotate(id: string, secret: string, keepOldUntil: number | null): WebhookAddress {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`address not found: ${id}`);
    const next: WebhookAddress = { ...existing, secret, updatedAt: this.nowMs() };
    delete next.previousSecret;
    if (keepOldUntil !== null && existing.secret !== undefined) {
      next.previousSecret = { secret: existing.secret, until: keepOldUntil };
    }
    this.write(next);
    this.cache.set(id, next);
    return next;
  }

  /**
   * Let the sender hand over the secret again: the one held is dropped, and a
   * `saveSecret` handshake is taken for a while from now.
   */
  armHandshake(id: string): WebhookAddress {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`address not found: ${id}`);
    const now = this.nowMs();
    const next: WebhookAddress = {
      ...existing,
      handshakeUntil: now + HANDSHAKE_WINDOW_MS,
      updatedAt: now,
    };
    delete next.secret;
    delete next.previousSecret;
    this.write(next);
    this.cache.set(id, next);
    return next;
  }

  /** Take a delivery this address accepted (`DeliveryMemory.remember`). */
  rememberDelivery(id: string, delivery: Delivery): 'new' | 'duplicate' | 'full' {
    return this.deliveries.remember(id, delivery);
  }

  /** End the overlap now. */
  endPrevious(id: string): WebhookAddress {
    const existing = this.cache.get(id);
    if (!existing) throw new Error(`address not found: ${id}`);
    const next: WebhookAddress = { ...existing, updatedAt: this.nowMs() };
    delete next.previousSecret;
    this.write(next);
    this.cache.set(id, next);
    return next;
  }

  delete(id: string): boolean {
    if (!this.cache.delete(id)) return false;
    assertValidAddressId(id);
    const path = join(this.dir, `${id}.json`);
    if (existsSync(path)) rmSync(path);
    this.secrets.set(id, undefined);
    this.windows.set(id, undefined);
    this.deliveries.forget(id);
    return true;
  }

  /** The secrets are locked first, so a stop in between loses none that the file held. */
  private write(address: WebhookAddress): void {
    assertValidAddressId(address.id);
    this.secrets.set(address.id, heldBy(address));
    const { handshakeUntil, secret: _secret, previousSecret: _previous, ...file } = address;
    this.windows.set(address.id, handshakeUntil);
    writeJsonDurable(join(this.dir, `${address.id}.json`), file);
  }
}

/** What webhook ingress and the routes need to know about addresses; the job store answers it. */
export interface AddressBook {
  listAddresses(): WebhookAddressView[];
  getAddress(id: string): WebhookAddressView | null;
  /** Why a signed request to this address cannot be checked, when its secret is unreadable. */
  secretProblem(id: string): string | undefined;
  /** The jobs whose trigger names this address (not those on a group it is in). */
  jobsOnAddress(id: string): Job[];
  /** The jobs whose trigger names this group. */
  jobsOnGroup(groupId: string): Job[];
  patchAddress(id: string, patch: WebhookAddressPatch, by?: ChangedBy): WebhookAddressView;
  /** A new address made on its own: it stays until deleted (spec/08 § Addresses). */
  createStandaloneAddress(input: NewAddress, by?: ChangedBy): WebhookAddressView;
  /** Delete an address. Refuses while an ordinary job listens on it; subscriptions and watches go with it. */
  deleteAddress(id: string): void;
  /** New secret; the old one keeps working until `keepOldUntil` (epoch ms) when given. */
  rotateSecret(
    id: string,
    secret: string,
    keepOldUntil: number | null,
    by?: ChangedBy,
  ): WebhookAddressView;
  endPreviousSecret(id: string): WebhookAddressView;
  /** Reopen the window in which the sender's handshake sets the secret. Refuses an address with no such handshake. */
  armHandshake(id: string): WebhookAddressView;
  /** Take a delivery the address accepted: `duplicate` when it already has it, `full` when it can hold no more. */
  rememberDelivery(id: string, delivery: Delivery): 'new' | 'duplicate' | 'full';
  listGroups(): WebhookGroupView[];
  getGroup(id: string): WebhookGroupView | null;
  createGroup(name: string, addressIds: string[]): WebhookGroupView;
  renameGroup(id: string, name: string): WebhookGroupView;
  /** Delete a group; jobs and subscriptions on it are deleted with it. */
  deleteGroup(id: string): void;
  addToGroup(id: string, addressIds: string[], by?: ChangedBy): WebhookGroupView;
  removeFromGroup(id: string, addressIds: string[]): WebhookGroupView;
  /** What chats listen on, beside the jobs (spec/08 § Subscriptions). */
  readonly subscriptions: SubscriptionStore;
  subscribe(
    chatId: string,
    trigger: JobTriggerInput,
    rest: {
      filter: string | null;
      line: string;
      expiresAt?: number | undefined;
      restricted?: true | undefined;
    },
    by?: ChangedBy,
  ): Subscription;
  /** Changes a subscription's filter or line. */
  resubscribe(
    sub: Subscription,
    change: { filter?: string; line?: string; restricted?: true | undefined },
    by?: { person: boolean },
  ): Subscription;
  setOutsideAccess(id: string, access: OutsideAccess | null): boolean;
  /** Ends a subscription; an address made for it goes too. */
  unsubscribe(id: string): boolean;
}
