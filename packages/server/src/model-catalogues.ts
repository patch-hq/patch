// What models each host offers (spec/02 § Model catalogue). The host's answer is the truth; this keeps its
// latest good one per host, so a host that is asleep still has a menu.
//
// A host is asked when it reports accounts, which it does on every link and whenever a credential changes,
// and on every read while it is online. The saved lists are re-derivable (the next answer restates them), so a
// file that cannot be read is logged and treated as no list.

import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PatchModelsResponseEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { z } from 'zod';
import { hostCalls, type HostCalls } from './chat-routes/host-call.js';
import type { HostLink } from './host-link.js';
import { writeAtomic } from './shared-settings/index.js';

const ASK_TIMEOUT_MS = 10_000;
/** More than any host offers: an answer past it is refused whole rather than cut. */
const MAX_MODELS = 5_000;
const ASKER = '_server';

const Saved = z
  .object({
    models: PatchModelsResponseEvent.shape.models.max(MAX_MODELS),
    errors: PatchModelsResponseEvent.shape.errors,
    fetchedAt: z.string(),
  })
  .strict();
type Saved = z.infer<typeof Saved>;

export interface HostModels {
  hostId: string;
  models: Saved['models'];
  errors: Saved['errors'];
  fetchedAt?: string;
}

/** `unanswered`: the host cannot be asked or did not answer, and nothing is saved for it. */
export type ModelRead = HostModels | 'unanswered';

interface HostEntry {
  saved?: Saved;
  /** The ask in flight, which a read joins. */
  asking?: { answer: Promise<ModelRead> };
  /** The newest ask whose answer was kept: an older ask answering later is not. */
  keptSeq: number;
}

export interface ModelCataloguesOptions {
  dir: string;
  hostLink: HostLink;
  idGenerator: () => string;
  logger: Logger;
  now?: () => number;
}

export class ModelCatalogues {
  private readonly hosts = new Map<string, HostEntry>();
  private readonly calls: HostCalls;
  private seq = 0;

  constructor(private readonly o: ModelCataloguesOptions) {
    this.calls = hostCalls(o.hostLink, o.idGenerator);
    this.load();
    o.hostLink.onEvent((event, fromHostId) => {
      if (event.type !== 'host.account' || fromHostId === null) return;
      this.ask(fromHostId, true).catch((err: unknown) =>
        o.logger.error(
          { hostId: fromHostId, err: (err as Error).message },
          'model list ask failed',
        ),
      );
    });
  }

  /** The host's models: its own answer while it is online, else the saved list. */
  async read(hostId: string): Promise<ModelRead> {
    const answer = this.o.hostLink.isOnline(hostId) ? await this.ask(hostId, false) : 'unanswered';
    if (answer !== 'unanswered') return answer;
    const saved = this.hosts.get(hostId)?.saved;
    return saved ? { hostId, ...saved } : 'unanswered';
  }

  forget(hostId: string): void {
    this.hosts.delete(hostId);
    rmSync(this.file(hostId), { force: true });
  }

  /** `fresh` asks again even with an ask in flight, which began before whatever changed. */
  private ask(hostId: string, fresh: boolean): Promise<ModelRead> {
    let host = this.hosts.get(hostId);
    if (!host) this.hosts.set(hostId, (host = { keptSeq: 0 }));
    if (!fresh && host.asking) return host.asking.answer;
    const entry = host;
    const asking = {
      answer: this.exchange(hostId, entry, ++this.seq).finally(() => {
        if (entry.asking === asking) entry.asking = undefined;
      }),
    };
    entry.asking = asking;
    return asking.answer;
  }

  private async exchange(hostId: string, host: HostEntry, seq: number): Promise<ModelRead> {
    const r = await this.calls.call(
      ASKER,
      'patch.models.response',
      ASK_TIMEOUT_MS,
      (requestId) => ({
        type: 'patch.models.request',
        requestId,
        hostId,
      }),
    );
    if (r === 'timeout') {
      this.o.logger.warn({ hostId }, 'host did not answer its model list');
      return 'unanswered';
    }
    if (r.hostId !== hostId || r.models.length > MAX_MODELS) {
      this.o.logger.error(
        { hostId, answeredAs: r.hostId, models: r.models.length },
        'model list refused',
      );
      return 'unanswered';
    }
    // Errors alone say a backend failed, not that the models are gone: the saved list stays, the errors go on.
    if (r.models.length === 0 && r.errors.length > 0) {
      return { hostId, models: host.saved?.models ?? [], errors: r.errors, ...fetched(host.saved) };
    }
    const saved: Saved = {
      models: r.models,
      errors: r.errors,
      fetchedAt: r.fetchedAt ?? new Date((this.o.now ?? Date.now)()).toISOString(),
    };
    this.keep(hostId, host, seq, saved);
    return { hostId, ...saved };
  }

  private keep(hostId: string, host: HostEntry, seq: number, saved: Saved): void {
    // Forgotten while asking, or answered after a newer ask: not this answer's to save.
    if (this.hosts.get(hostId) !== host || seq < host.keptSeq) return;
    host.keptSeq = seq;
    if (JSON.stringify(saved) === JSON.stringify(host.saved)) return;
    host.saved = saved;
    try {
      writeAtomic(this.file(hostId), JSON.stringify(saved));
    } catch (err) {
      this.o.logger.error({ hostId, err: (err as Error).message }, 'model list not saved');
    }
  }

  private file(hostId: string): string {
    return join(this.o.dir, `${encodeURIComponent(hostId)}.json`);
  }

  private files(): string[] {
    if (!existsSync(this.o.dir)) return [];
    try {
      return readdirSync(this.o.dir).filter((n) => n.endsWith('.json'));
    } catch (err) {
      this.o.logger.error(
        { dir: this.o.dir, err: (err as Error).message },
        'saved model lists ignored',
      );
      return [];
    }
  }

  private load(): void {
    for (const name of this.files()) {
      try {
        const saved = Saved.parse(JSON.parse(readFileSync(join(this.o.dir, name), 'utf8')));
        this.hosts.set(decodeURIComponent(name.replace(/\.json$/, '')), { saved, keptSeq: 0 });
      } catch (err) {
        this.o.logger.error({ file: name, err: (err as Error).message }, 'model list file ignored');
      }
    }
  }
}

const fetched = (saved: Saved | undefined) => (saved ? { fetchedAt: saved.fetchedAt } : {});
