// One-time changes to what this host has stored. Each runs once, in order; `host.json` keeps how many have run,
// and a migration is recorded only after it has finished, so one interrupted by a crash runs again whole.

import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ACCOUNT_PROVIDERS, type ProviderAccountsKey } from '@patch/wire';
import type { Daemon } from './chatRunner.js';
import type { HostStateStore } from './hostState.js';
import { chatDirOf } from './meta.js';

export interface MigrationInput {
  daemon: Daemon;
  secrets: Record<ProviderAccountsKey, readonly { id: string; auto?: boolean | undefined }[]>;
}

/**
 * A pin is a person's choice (spec/10 § Choosing an account), but the new-chat screen used to pin on its own.
 * Clear every pin except those to an account outside the order (`auto` off), which only a person could have chosen.
 */
function clearAutomaticPins({ daemon, secrets }: MigrationInput): void {
  const personal = new Set(
    ACCOUNT_PROVIDERS.flatMap((p) => secrets[p.accountsKey])
      .filter((a) => a.auto === false)
      .map((a) => a.id),
  );
  for (const meta of daemon.metaStore.list()) {
    const pin = meta.preferredAccountId;
    if (pin === undefined || personal.has(pin)) continue;
    // A chat that is not loaded stays unloaded: it is cleared in its stored meta, and its state goes out when
    // something loads it. A loaded chat is cleared and announced like any pin change.
    if (daemon.chatState.loaded(meta.chatId))
      daemon.settings.setPreferredAccount(meta.chatId, null);
    else daemon.metaStore.update(meta.chatId, ({ preferredAccountId: _pin, ...rest }) => rest);
  }
}

/** Requests were kept as `pending-decisions.json` without their cards, so those cannot be put back: each is withdrawn. */
function withdrawCardlessRequests({ daemon }: MigrationInput): void {
  for (const chatId of daemon.metaStore.ids()) {
    const path = join(chatDirOf(daemon.metaStore, chatId), 'pending-decisions.json');
    if (!existsSync(path)) continue;
    const left = z
      .array(z.object({ requestId: z.string() }))
      .parse(JSON.parse(readFileSync(path, 'utf8')));
    for (const { requestId } of left) {
      daemon.opts.emit({
        type: 'chat.permission_response',
        chatId,
        requestId,
        approve: false,
        decision: 'deny',
        withdrawn: true,
      });
    }
    unlinkSync(path);
  }
}

const MIGRATIONS: readonly ((input: MigrationInput) => void)[] = [
  clearAutomaticPins,
  withdrawCardlessRequests,
];

export function runHostMigrations(store: HostStateStore, input: MigrationInput): void {
  for (let done = store.get().migrations ?? 0; done < MIGRATIONS.length; done++) {
    MIGRATIONS[done]!(input);
    store.update({ migrations: done + 1 });
  }
}
