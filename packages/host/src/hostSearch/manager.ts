// Host search sessions (spec/02 § Searching, spec/03 § Host search): one per
// `searchId` the surface minted, mirroring `TerminalSessions`. A cancelled
// session sends nothing further, `done` included.

import { stat } from 'node:fs/promises';
import type { Logger } from 'pino';
import type {
  HostSearchMatch,
  PatchHostSearchCancelEvent,
  PatchHostSearchCloseEvent,
  PatchHostSearchRequestEvent,
  WireEvent,
} from '@patch/wire';
import { isCanonicalAbsolute } from '../hostFiles/errors.js';
import { HOST_SEARCH_MAX_MATCHES, searchContent } from './content.js';
import { fillIndex, firstPrefix, MAX_NAME_INDEXES, NameIndex, NameQuery } from './names.js';
import { planUnits } from './units.js';

type DoneError = NonNullable<Extract<WireEvent, { type: 'patch.host_search.done' }>['error']>;
type Frame = PatchHostSearchRequestEvent | PatchHostSearchCancelEvent | PatchHostSearchCloseEvent;

/** How much longer the list is before a search is answered again. */
const ANSWER_GROWTH = 1.5;

export interface HostSearchManagerOptions {
  emit: (event: WireEvent) => void;
  logger: Logger;
  /** The host's project folders, most recently used first. */
  projects: () => readonly string[];
}

interface Running {
  cancelled: boolean;
  stop: AbortController;
}

interface Session {
  root: string;
  outside: boolean;
  /** Fills in as the listing goes. */
  index: NameIndex;
  /** Settles when every unit is listed; rejects when the listing failed. */
  finished: Promise<void>;
  stop: AbortController;
}

export class HostSearchManager {
  private readonly running = new Map<string, Running>();
  /** Name-search sessions by `indexId`, oldest first. */
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly opts: HostSearchManagerOptions) {}

  handle(event: Frame): void {
    if (event.type === 'patch.host_search.cancel') this.cancel(event.searchId);
    else if (event.type === 'patch.host_search.close') this.dropSession(event.indexId);
    else void this.start(event);
  }

  /** For a clean host shutdown. */
  cancelAll(): void {
    for (const id of [...this.running.keys()]) this.cancel(id);
    for (const id of [...this.sessions.keys()]) this.dropSession(id);
  }

  private cancel(searchId: string): void {
    const r = this.running.get(searchId);
    if (!r) return;
    r.cancelled = true;
    r.stop.abort();
    this.running.delete(searchId);
  }

  private dropSession(indexId: string): void {
    this.sessions.get(indexId)?.stop.abort();
    this.sessions.delete(indexId);
  }

  private async start(event: PatchHostSearchRequestEvent): Promise<void> {
    const { searchId, root, forSurfaceId } = event;
    const send = (e: WireEvent): void =>
      this.opts.emit(forSurfaceId === undefined ? e : ({ ...e, forSurfaceId } as WireEvent));
    const done = (ok: boolean, extra: { truncated?: boolean; error?: DoneError } = {}): void => {
      this.running.delete(searchId);
      send({ type: 'patch.host_search.done', searchId, ok, ...extra });
    };
    const fail = (code: DoneError['code'], message: string): void =>
      done(false, { error: { code, message } });

    const control: Running = { cancelled: false, stop: new AbortController() };
    this.running.set(searchId, control);
    if (!isCanonicalAbsolute(root)) {
      return fail('path_invalid', `root must be absolute and normalised: ${root}`);
    }
    try {
      if (!(await stat(root)).isDirectory())
        return fail('not_a_directory', `not a directory: ${root}`);
      if (control.cancelled) return;
    } catch (err) {
      if (control.cancelled) return;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM')
        return fail('permission_denied', `permission denied: ${root}`);
      return fail('not_found', `nothing at ${root}`);
    }

    try {
      const truncated =
        event.kind === 'names'
          ? await this.names(event, control, send)
          : await this.content(event, control, send);
      if (!control.cancelled) done(true, truncated ? { truncated: true } : {});
    } catch (err) {
      if (control.cancelled) return;
      this.opts.logger.warn({ searchId, err: (err as Error).message }, 'host search failed');
      fail('internal', `search failed: ${(err as Error).message}`);
    }
  }

  private async content(
    event: PatchHostSearchRequestEvent,
    control: Running,
    send: (e: WireEvent) => void,
  ): Promise<boolean> {
    let count = 0;
    let truncated = false;
    const plan = planUnits(
      event.root,
      this.opts.projects(),
      control.stop.signal,
      {},
      event.outsideProjects === true,
    );
    const dropped = await searchContent(
      plan,
      event.query,
      event.caseSensitive === true,
      (batch: HostSearchMatch[]) => {
        if (control.cancelled || truncated) return;
        const matches = batch.slice(0, HOST_SEARCH_MAX_MATCHES - count);
        count += matches.length;
        send({ type: 'patch.host_search.result', searchId: event.searchId, matches });
        if (count >= HOST_SEARCH_MAX_MATCHES) {
          truncated = true;
          control.stop.abort();
        }
      },
      control.stop.signal,
    );
    return truncated || dropped;
  }

  /** Answers from what is listed so far, and again each time that changes the answer, until the listing ends. */
  private async names(
    event: PatchHostSearchRequestEvent,
    control: Running,
    send: (e: WireEvent) => void,
  ): Promise<boolean> {
    // Cancelling a keystroke leaves the file listing running: the next one needs it.
    const { index, finished } = this.sessionFor(event);
    const query = new NameQuery(index, event.query, {
      folders: event.folders === true,
      first: firstPrefix(event.root, event.first),
    });
    const answer = () => {
      const a = query.answer();
      if (a.changed && !control.cancelled) {
        const { files, folders } = a;
        send({
          type: 'patch.host_search.result',
          searchId: event.searchId,
          files,
          ...(folders ? { folders } : {}),
        });
      }
      return a;
    };
    answer();
    // Growth between answers is a proportion, so a search sends a few dozen frames however long the list.
    let answeredAt = index.paths.length;
    const unwatch = index.watch(() => {
      if (index.paths.length < answeredAt * ANSWER_GROWTH) return;
      answeredAt = index.paths.length;
      answer();
    });
    const cancelled = new Promise<void>((resolve) =>
      control.stop.signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    try {
      await Promise.race([finished, cancelled]);
    } finally {
      unwatch();
    }
    return control.cancelled ? false : answer().truncated;
  }

  /** The surface's name-search session for this root, listing the files on its first keystroke. */
  private sessionFor(event: PatchHostSearchRequestEvent): Session {
    const id = event.indexId ?? event.searchId;
    const outside = event.outsideProjects === true;
    const existing = this.sessions.get(id);
    if (existing?.root === event.root && existing.outside === outside) return existing;
    this.dropSession(id);
    const stop = new AbortController();
    const index = new NameIndex();
    const plan = planUnits(event.root, this.opts.projects(), stop.signal, {}, outside);
    const finished = fillIndex(index, plan, stop.signal);
    // A failed listing is not kept: the next keystroke lists again.
    finished.catch(() => {
      if (this.sessions.get(id)?.finished === finished) this.sessions.delete(id);
    });
    const session: Session = { root: event.root, outside, index, finished, stop };
    this.sessions.set(id, session);
    if (this.sessions.size > MAX_NAME_INDEXES) this.dropSession(this.sessions.keys().next().value!);
    return session;
  }
}
