// Server-owned list view (spec/05 § List view): which chats the list shows and
// how it groups and orders them, one choice for the whole account so every
// surface opens on the same view. Persisted to `<dataDir>/list-view.json`
// (atomic write). It is re-derivable state: a corrupt file is logged loudly and
// read as the default, never thrown.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { DEFAULT_LIST_VIEW, ListView } from '@patch/wire';
import { writeAtomic } from './shared-settings/store.js';

export class ListViewStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn'> | undefined;
  private current: ListView;
  private readonly handlers = new Set<(v: ListView) => void>();

  constructor(opts: { dataDir?: string; logger?: Pick<Logger, 'warn'> }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'list-view.json') : null;
    this.logger = opts.logger;
    this.current = this.load();
  }

  private load(): ListView {
    if (!this.path || !existsSync(this.path)) return DEFAULT_LIST_VIEW;
    try {
      return ListView.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (err) {
      this.logger?.warn(
        { path: this.path, err: (err as Error).message },
        'list-view: unreadable file; starting from the default',
      );
      return DEFAULT_LIST_VIEW;
    }
  }

  get(): ListView {
    return this.current;
  }

  /**
   * Merge a change in and tell every surface, even when nothing moved: the sender holds its change until the
   * server's answer carries it.
   */
  set(patch: Partial<ListView>): void {
    const next: ListView = { ...this.current, ...patch };
    const keys = Object.keys(next) as (keyof ListView)[];
    if (keys.some((k) => next[k] !== this.current[k])) {
      this.current = next;
      if (this.path) writeAtomic(this.path, JSON.stringify(next, null, 2));
    }
    for (const h of this.handlers) {
      try {
        h(this.current);
      } catch (err) {
        this.logger?.warn({ err: (err as Error).message }, 'list-view: handler threw');
      }
    }
  }

  onChange(handler: (v: ListView) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
}
