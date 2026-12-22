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
import { buildIndex, listFiles, MAX_NAME_INDEXES, searchNames, type NameIndex } from './names.js';

type DoneError = NonNullable<Extract<WireEvent, { type: 'patch.host_search.done' }>['error']>;
type Frame = PatchHostSearchRequestEvent | PatchHostSearchCancelEvent | PatchHostSearchCloseEvent;

export interface HostSearchManagerOptions {
  emit: (event: WireEvent) => void;
  logger: Logger;
}

interface Running {
  cancelled: boolean;
  kill: () => void;
}

interface Session {
  root: string;
  index: Promise<NameIndex>;
  kill: () => void;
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
    r.kill();
    this.running.delete(searchId);
  }

  private dropSession(indexId: string): void {
    this.sessions.get(indexId)?.kill();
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

    const control: Running = { cancelled: false, kill: () => {} };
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
    const run = searchContent(
      event.root,
      event.query,
      event.caseSensitive === true,
      (batch: HostSearchMatch[]) => {
        if (control.cancelled || truncated) return;
        const matches = batch.slice(0, HOST_SEARCH_MAX_MATCHES - count);
        count += matches.length;
        send({ type: 'patch.host_search.result', searchId: event.searchId, matches });
        if (count >= HOST_SEARCH_MAX_MATCHES) {
          truncated = true;
          run.kill();
        }
      },
    );
    control.kill = run.kill;
    await run.done;
    return truncated;
  }

  private async names(
    event: PatchHostSearchRequestEvent,
    control: Running,
    send: (e: WireEvent) => void,
  ): Promise<boolean> {
    // Cancelling a keystroke leaves the file listing running: the next one needs it.
    const index = await this.sessionFor(event).index;
    if (control.cancelled) return false;
    const { files, truncated } = searchNames(index, event.query);
    send({ type: 'patch.host_search.result', searchId: event.searchId, files });
    return truncated;
  }

  /** The surface's name-search session for this root, listing the files on its first keystroke. */
  private sessionFor(event: PatchHostSearchRequestEvent): Session {
    const id = event.indexId ?? event.searchId;
    const existing = this.sessions.get(id);
    if (existing?.root === event.root) return existing;
    this.dropSession(id);
    let kill = (): void => {};
    const index = listFiles(event.root, (k) => (kill = k)).then((listing) =>
      buildIndex(event.root, listing),
    );
    // A failed listing is not kept: the next keystroke lists again.
    index.catch(() => {
      if (this.sessions.get(id)?.root === event.root) this.sessions.delete(id);
    });
    const session: Session = { root: event.root, index, kill: () => kill() };
    this.sessions.set(id, session);
    if (this.sessions.size > MAX_NAME_INDEXES) this.dropSession(this.sessions.keys().next().value!);
    return session;
  }
}
