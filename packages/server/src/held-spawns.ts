// What a new chat asked for while its host was away, kept until the host takes the chat or refuses it.
//
// The spawn itself waits in the host's inbox, which is the host's to empty; this is the server's own copy of what the
// person typed into it (its prompt, its model), so a refusal on the host's return can hand it back as a draft instead
// of losing it. Re-derivable in the sense of draft stores: a corrupt file is logged and the store starts empty.

import { join } from 'node:path';
import type { Logger } from 'pino';
import { readDraftFile, writeDraftFile } from './draft-file.js';

export interface HeldSpawn {
  prompt?: string;
  model?: string;
  continuedFrom?: string;
}

export class HeldSpawnStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn'> | undefined;
  private held: Record<string, HeldSpawn>;

  constructor(opts: { dataDir?: string; logger?: Pick<Logger, 'warn'> }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'held-spawns.json') : null;
    this.logger = opts.logger;
    this.held = Object.fromEntries(
      readDraftFile(this.path, 'held-spawns', this.logger).filter(
        ([, v]) => typeof v === 'object' && v !== null,
      ),
    ) as Record<string, HeldSpawn>;
  }

  put(chatId: string, spawn: HeldSpawn): void {
    this.held = { ...this.held, [chatId]: spawn };
    writeDraftFile(this.path, 'held-spawns', this.held, this.logger);
  }

  /** What the spawn asked for, left in place until `forget`: the draft is written before anything is let go. */
  get(chatId: string): HeldSpawn | undefined {
    return this.held[chatId];
  }

  forget(chatId: string): void {
    if (!(chatId in this.held)) return;
    const { [chatId]: _gone, ...rest } = this.held;
    this.held = rest;
    writeDraftFile(this.path, 'held-spawns', this.held, this.logger);
  }
}
