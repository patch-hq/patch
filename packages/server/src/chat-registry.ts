// Server-side cache of chat state, populated by `chat.spawned` + `chat.state`
// events from the host. Drives REST endpoints like `GET /api/chats` so HTTP
// surfaces (CLI cold-start, mobile pull-to-refresh) don't need a live WS.
//
// The host runs a chat's work and reports facts about it; the server owns the
// chat index built from them: written to `chat-index.jsonl` in the account's
// folder as it changes and read back at startup, so a restart begins from what
// the server knew rather than from nothing. The
// server's record decides that a chat exists, not a host's report of what it
// holds: a chat a host does not mention again after a restart (its folder was
// not carried across, its host was replaced) stays, and goes only when it is
// deleted or removed.
//
// Phantom-row gating (group 8 / DX-M1): a `chat.state` event for a chatId
// the registry has never seen `chat.spawned` for is dropped (with a warn).
// Without this, a `setPinned` / `setArchived` rejection that nevertheless
// emits a chat.state would synthesise a row from thin air. `chat.error` with
// a spawn-time code (`folder_not_found`) tears the row down — the spawn
// failed, the row should not exist.

import { parsePersisted } from './persisted-json.js';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import type { Logger } from 'pino';
import {
  deriveStatus,
  type AccountStateLookup,
  type AwayHost,
  emptyFacts,
  AT_REST,
  factsOnHostSnapshot,
  isAllowedTransition,
  isMidTurn,
  nextStatus,
  restoredFacts,
  type ChatStatusFacts,
} from './chat-status.js';
import type {
  ChatErrorCode,
  ChatStateEvent,
  ChatStatusInfo,
  EffortLevel,
  PendingWake,
  TodoItem,
  PermissionMode,
  StatusKind,
  WireEvent,
  ChatContextUsage,
  GoalProgress,
  HostChatFacts,
  FinishedGoal,
  ReminderEvery,
  ChatBranch,
} from '@patch/wire';
import { isReservedSpecialThread, type ChatQuery, type SnoozeRecord } from '@patch/wire';
import { matches } from './chat-query.js';
import { SectionWatchedMap } from './chat-section-watch.js';

export interface ChatSummary {
  chatId: string;
  name: string | null;
  /**
   * One-line snippet of the first user message (G2-d4). Lets the sidebar label
   * unnamed/archived rows distinctly even when several share a folder basename.
   * Null until the first user turn lands.
   */
  preview: string | null;
  /**
   * One-line snippet of the chat's latest user/assistant message and the host's
   * high-water seq, mirrored from `chat.state`. They let the roster (REST) carry
   * what the phone otherwise learns only from a live subscription. Optional: a
   * row from before the fields, or from an older host, has neither.
   */
  lastMessagePreview?: string | null;
  lastSeq?: number;
  /** The seq of the latest agent message; the unread dot reads this, not `lastSeq`. */
  lastMessageSeq?: number;
  /**
   * The chat's goal (patch/todo.md — `/goal`), mirrored from the host's
   * `chat.state`. `null` when unset. Lets REST surfaces show the goal at the top
   * of the chat on cold-start without waiting for a live WS.
   */
  goal: string | null;
  /** Live progress on the chat's active goal, mirrored from the host's `chat.state`. */
  goalProgress: GoalProgress | null;
  /** Goals that start in order once the active one is met, mirrored from `chat.state`. */
  goalQueue: string[];
  goalReminderEvery: ReminderEvery | null;
  goalCheckInEvery: ReminderEvery | null;
  /** The chat's most recently finished goal, mirrored from the host's `chat.state`. */
  lastGoal: FinishedGoal | null;
  /**
   * The chat's reminder (patch/todo.md — Reminders), mirrored from the host's
   * `chat.state`. `null` when unset. Lets REST surfaces show the reminder at the
   * top of the chat on cold-start without waiting for a live WS.
   */
  reminder: string | null;
  /**
   * The chat's auto-generated one-line status summary and its kind, mirrored
   * from the host's `chat.state`. `null` until one is generated. The Manager
   * watch loop reports it as the human-readable half of a watch event, and the
   * Manager view's Threads strip renders it per row (`01-server.md`
   * § Responsibilities, `14-design-web.md` § Manager view).
   */
  statusSummary: string | null;
  statusKind: StatusKind | null;
  /**
   * Whether `statusKind` is declared (a real `patch_ask_human`/`patch_surface`
   * call) rather than a generated guess — see `wire/events.ts` § statusDeclared.
   */
  statusDeclared: boolean | null;
  /**
   * The chat's pending self-wake (spec/02 § Self-wake), mirrored from the
   * host's `chat.state`. `null` when nothing is armed. Lets a surface render
   * the wake bar on cold-start instead of waiting for the next live `chat.state`.
   */
  pendingWake: PendingWake | null;
  /**
   * The chat's task list (spec/02 § Task list), mirrored from the host's
   * `chat.state`. Empty until the agent writes one. Lets a surface render the
   * task bar on cold-start instead of waiting for the next live `chat.state`.
   */
  todos: TodoItem[];
  /**
   * The host this chat is pinned to, from `chat.spawned`, and changed only by
   * moving the chat (`rehome`). The mirror records it because routing a surface event to a chat's
   * host needs to know which one owns it, and REST callers list chats
   * grouped by host.
   */
  hostId: string;
  /**
   * The EFFECTIVE permission mode the chat's next turn will use, as the host
   * resolved it. Mirrored, never re-derived: the server does not know the
   * host's default and would have to guess (spec/02 § Permission mode).
   */
  permissionMode: PermissionMode;
  folder: string;
  status: 'active' | 'archived' | 'errored' | 'deleted';
  pinned: boolean;
  /**
   * ms epoch when the chat was last pinned. Drives sidebar ordering: pinned
   * chats sort by `pinnedAt` desc (most-recent-pinned at top per spec/04).
   */
  pinnedAt: number | null;
  /**
   * A special thread turned off (spec/06 § Disabled), mirrored from the
   * host's `chat.state`. Only meaningful for Manager —
   * `false` for every ordinary chat.
   */
  disabled: boolean;
  /**
   * ms epoch the chat is snoozed until (spec/04 § Snooze), or `null` when it is
   * not snoozed. Snoozed ⇔ `snoozedUntil > now`, so a lapsed snooze needs no
   * event to bring the chat back into the active list.
   */
  snoozedUntil: number | null;
  /** What each snooze was and what happened in it (spec/04 § Snooze), oldest first. */
  snoozeRecords: SnoozeRecord[];
  /**
   * The snoozed chat needs the user, so it is listed and notified as active until
   * that is dealt with (spec/04 § Snooze). The host derives it; absent from rows
   * stored before the field, and read as not shown.
   */
  snoozeShown?: boolean;
  /** ms epoch the current run began, or `null` when not running. */
  runningSince: number | null;
  /**
   * Running out of the active list (spec/04 § Hidden), mirrored from the
   * host's `chat.state`. Drawn only in the sidebar's Hidden section.
   */
  hidden: boolean;
  lastUpdated: number;
  /**
   * ms epoch of the user's own last activity on this chat, mirrored from the
   * host's `chat.state` (spec/14 § Sidebar ordering). Drives sidebar
   * ordering instead of `lastUpdated` — an agent reply, a status change, a
   * job tick or a finished turn never moves it. Falls back to `lastUpdated`
   * when a host predating the field omits it, which is no worse than the
   * sort behaviour before this field existed.
   */
  lastUserActivity: number;
  /** ms epoch the chat was created, when the host reports it (sidebar Created sort). */
  createdAt?: number;
  /**
   * The job whose `spawn` action created this chat (spec/08 § Action), or
   * `null` for a chat a user/surface spawned. Looked up from the injected
   * `jobChatLinks` at `chat.spawned` time — never from the wire event itself,
   * since an old host has no notion of jobs and never sends one. Drives the
   * sidebar's Automations group (spec/14 § Sidebar).
   */
  jobId: string | null;
  /**
   * spec/04 § Provider switches, § Moving to another host — the chat this one
   * continues, and the chat that continues it. Server-owned: recorded by
   * `linkContinuation` when a linked chat is spawned, never from a host frame,
   * so every merge carries them forward. Absent on a chat with no link.
   */
  continuedFrom?: string;
  continuedIn?: string;
  /** The `localId` the spawning surface named; a repeat spawn naming it is answered with this chat. Server-owned. */
  spawnLocalId?: string;
  /**
   * ms epoch the server saw the chat become archived / deleted (spec/04 § Chat
   * model). Stamped on a change it observed in a chat it already held and
   * cleared when the chat leaves that status; absent for a chat that was
   * already there when the server first saw it, which is not guessed.
   */
  archivedAt?: number;
  deletedAt?: number;
  /** User and assistant messages in the server's record of the chat; absent where it holds none. */
  messageCount?: number;
  /**
   * The model this chat is running on: what it resolved to at spawn (spec/04 §
   * Spawn), kept in step with any later change by the `model` the host
   * carries on `chat.state` (spec/04 § Model). `null` when the spawning host
   * had no model catalogue support configured (an older host, or a minimal
   * test one) — it spawned the chat without one to report.
   */
  model: string | null;
  /**
   * The Claude thinking-effort override this chat is running at (spec/04 §
   * Effort), mirrored from `chat.state`. `null` means either no override is
   * set or the chat is on the Codex backend — same as the host's own
   * `ChatStateEvent.effort`, since a cold-start surface cannot tell the two
   * apart from this alone and doesn't need to: either way there is no
   * override to show.
   */
  effort: EffortLevel | null;
  /**
   * How many of this chat's backgrounded commands and sub-agents are still
   * running, as the host reported on `chat.state` (spec/02 § Background task
   * completions). Mirrored so a surface that cold-starts over REST knows a chat
   * is still working before the next live state frame — that frame only comes
   * when something changes, so without this a reload would show the finished
   * tick on a chat with work in flight for as long as the work took.
   *
   * `null` means UNKNOWN, and is not `0`: a host that predates the field
   * never reports one, and a surface must draw no background state at all
   * rather than claim nothing is running (spec/12 — NO FALLBACK).
   */
  backgroundTasks: number | null;
  /** The running sub-agent share of `backgroundTasks`; `null` is unknown. */
  runningAgents: number | null;
  /**
   * How full the chat's context window is, as the host last reported on
   * `chat.state` (spec/14 § Composer — context ring). Mirrored for the same
   * cold-start reason as `backgroundTasks`. `null` means nothing measured.
   */
  context: ChatContextUsage | null;
  /** A special thread's current provider session, as its host last reported (spec/06 § Bounded context). */
  session?: ChatStateEvent['session'];
  /** Latest host-reported branch graph, retained for server-copy takeover. */
  branches: ChatBranch[];
  activeBranchId: string | null;
  /**
   * The chat's status as this server derives it (spec/12 § Chat status).
   * Optional only so a registry file written before it existed still loads.
   */
  chatStatus?: ChatStatusInfo;
  /** Where this row last changed in the account feed (spec/03 § Account feed). */
  feedPos?: number;
}

/** The account's read marks as the registry needs them (`read-marks.ts`). */
export interface ReadMarkLookup {
  get(chatId: string): number;
  forget(chatId: string): void;
}

export interface ChatRegistryOptions {
  logger?: Pick<Logger, 'warn'>;
  /** Injectable clock — snooze filtering compares `snoozedUntil` against it. */
  now?: () => number;
  /**
   * Server-owned chatId → jobId map (`jobs/chat-links.ts`), consulted on
   * `chat.spawned` to tag a job-spawned chat's row. Absent → every chat's
   * `jobId` is `null` (no automations, e.g. tests that don't need them).
   */
  jobChatLinks?: { get(chatId: string): string | null };
  /**
   * Where the chat index is kept between runs (`<dataDir>/chat-index.jsonl`):
   * one line appended per changed chat. Absent keeps it in memory only, as a
   * bare-registry test wants.
   */
  persistPath?: string;
  /**
   * The whole-file mirror older servers wrote (`<dataDir>/chat-registry.json`).
   * Read once when there is no index yet, then deleted at the next write.
   */
  legacyPath?: string;
}

/** How long a change waits before the mirror is written, so a burst is one write. */
const PERSIST_DELAY_MS = 1_000;

/** Superseded lines the index may carry past twice its live entries before it is rewritten. */
const COMPACT_SLACK_LINES = 1_000;

/** Spawn-time error codes that should remove the chat from the registry. */
// Read against a decoded code, which may be one a newer host added.
const SPAWN_TIME_ERROR_CODES: ReadonlySet<string> = new Set<ChatErrorCode>(['folder_not_found']);

export class ChatRegistry {
  private readonly chats: SectionWatchedMap;
  /** chatIds we've observed `chat.spawned` for. Gates `chat.state` admission. */
  private readonly spawnedSet = new Set<string>();
  /** `spawnLocalId` → chatId, for the rows that carry one. */
  private readonly spawnLocalIds = new Map<string, string>();
  /**
   * Hosts whose full chat list this mirror holds. Empty at server start: a
   * host re-announces every chat right after `auth.ok` and closes that burst
   * with `folders.list`, so once its `folders.list` has been observed, a chat
   * this mirror does not know is not on that host.
   */
  private readonly syncedHosts = new Set<string>();
  private readonly logger: Pick<Logger, 'warn'> | undefined;
  private readonly now: () => number;
  private readonly jobChatLinks: { get(chatId: string): string | null } | undefined;
  private readonly persistPath: string | null;
  private readonly legacyPath: string | null;
  /** The row object last written for each chat. Rows are replaced, never edited, so a different object means a change. */
  private written = new Map<string, ChatSummary>();
  /** Lines now in the index file, superseded ones included. */
  private indexLines = 0;
  /** Each live entry's line as last written, so a rewrite of the index does not serialise every row again. */
  private readonly lines = {
    c: new Map<string, string>(),
    f: new Map<string, string>(),
  };
  /** While the index is being rewritten: the lines appended since the rewrite took its snapshot. */
  private compacting: string[] | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  /** The account feed's latest position: one more each time a row changes. */
  private feedCounter = 0;
  /** What the server knows of each chat, from which its status is derived (`chat-status.ts`). Saved with the mirror. */
  private readonly facts = new Map<string, ChatStatusFacts>();
  private writtenFacts = new Map<string, ChatStatusFacts>();
  /** Work the server itself holds for a chat (the message queue). */
  private owed: (chatId: string) => boolean = () => false;
  /** Each account's state, as the shared settings hold it (spec/10 § Account states). */
  private accountState: AccountStateLookup = () => undefined;
  /** The account's read mark per chat, which is the server's and never a host's. */
  private readMarks: ReadMarkLookup | null = null;
  /** Told of every status change a fact made that no host `chat.state` carries. */
  private readonly statusListeners = new Set<(event: ChatStateEvent) => void>();
  /** The latest turn details each chat's host reported, carried on the server's own frames. */
  private readonly turnDetails = new Map<
    string,
    Pick<ChatStateEvent, 'turnOrigin' | 'stoppedBy' | 'turnSummary'>
  >();
  /** Frames the event gate has already applied, so the event tap does not apply them twice. */
  private readonly gated = new WeakSet<object>();

  constructor(opts: ChatRegistryOptions = {}) {
    this.logger = opts.logger;
    this.now = opts.now ?? (() => Date.now());
    this.chats = new SectionWatchedMap({ isSnoozed: (c) => this.isSnoozed(c) });
    this.jobChatLinks = opts.jobChatLinks;
    this.persistPath = opts.persistPath ?? null;
    this.legacyPath = opts.legacyPath ?? null;
    this.restore();
  }

  /**
   * Append what changed since the last write and return. One line per changed
   * chat, so a change costs the size of one row however many chats there are.
   * Call on shutdown.
   */
  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.persistPath === null) return;
    try {
      const lines: string[] = [];
      for (const [chatId, row] of this.chats) {
        if (this.written.get(chatId) === row) continue;
        const line = JSON.stringify({ c: row });
        this.lines.c.set(chatId, line);
        this.written.set(chatId, row);
        lines.push(line);
      }
      for (const chatId of this.written.keys()) {
        if (this.chats.has(chatId)) continue;
        lines.push(JSON.stringify({ x: chatId }));
        this.written.delete(chatId);
        this.lines.c.delete(chatId);
      }
      for (const [chatId, f] of this.facts) {
        if (this.writtenFacts.get(chatId) === f) continue;
        const line = JSON.stringify({ f: [chatId, f] });
        this.lines.f.set(chatId, line);
        this.writtenFacts.set(chatId, f);
        lines.push(line);
      }
      for (const chatId of this.writtenFacts.keys()) {
        if (this.facts.has(chatId)) continue;
        this.writtenFacts.delete(chatId);
        this.lines.f.delete(chatId);
      }
      if (lines.length > 0) {
        appendFileSync(this.persistPath, lines.join('\n') + '\n');
        this.indexLines += lines.length;
        this.compacting?.push(...lines);
      }
      if (this.legacyPath && existsSync(this.legacyPath)) unlinkSync(this.legacyPath);
      if (
        this.compacting === null &&
        this.indexLines > this.liveLines() * 2 + COMPACT_SLACK_LINES
      ) {
        void this.compactInBackground();
      }
    } catch (err) {
      this.logger?.warn({ err }, 'chat-registry: could not write the chat index');
    }
  }

  /** Lines a compacted index holds: one per chat row and facts. */
  private liveLines(): number {
    return this.lines.c.size + this.lines.f.size;
  }

  private snapshot(): string[] {
    return [...this.lines.c.values(), ...this.lines.f.values()];
  }

  /** Rewrite the index as one line per live entry, dropping the superseded ones. Startup only: it blocks. */
  private compact(): void {
    if (this.persistPath === null) return;
    const tmp = `${this.persistPath}.tmp`;
    const lines = this.snapshot();
    writeFileSync(tmp, lines.length > 0 ? lines.join('\n') + '\n' : '');
    renameSync(tmp, this.persistPath);
    this.indexLines = lines.length;
  }

  /**
   * The same rewrite while the server runs. The index is tens of megabytes on a
   * busy account, so it is written and synced off the event loop; lines appended
   * meanwhile go to the old file as usual and are added to the new one before it
   * replaces it, so nothing written during the rewrite is lost.
   */
  private async compactInBackground(): Promise<void> {
    if (this.persistPath === null) return;
    const path = this.persistPath;
    const tmp = `${path}.tmp`;
    const lines = this.snapshot();
    const meanwhile: string[] = [];
    this.compacting = meanwhile;
    try {
      const fh = await open(tmp, 'w');
      try {
        if (lines.length > 0) await fh.writeFile(lines.join('\n') + '\n');
        // Synced here, so the rename below has no data left to force out.
        await fh.sync();
      } finally {
        await fh.close();
      }
      if (meanwhile.length > 0) appendFileSync(tmp, meanwhile.join('\n') + '\n');
      renameSync(tmp, path);
      this.indexLines = lines.length + meanwhile.length;
    } catch (err) {
      this.logger?.warn({ err }, 'chat-registry: could not compact the chat index');
      rmSync(tmp, { force: true });
    } finally {
      this.compacting = null;
    }
  }

  /** Settles once any rewrite in progress has finished. For tests and shutdown ordering. */
  async idle(): Promise<void> {
    while (this.compacting !== null) await new Promise((r) => setTimeout(r, 5));
  }

  private markDirty(): void {
    if (this.persistPath === null || this.persistTimer) return;
    this.persistTimer = setTimeout(() => this.flush(), PERSIST_DELAY_MS);
    this.persistTimer.unref();
  }

  private adopt(chat: ChatSummary): boolean {
    if (typeof chat?.chatId !== 'string' || chat.chatId === '') return false;
    this.chats.set(chat.chatId, chat);
    this.spawnedSet.add(chat.chatId);
    if (chat.spawnLocalId !== undefined) this.spawnLocalIds.set(chat.spawnLocalId, chat.chatId);
    if ((chat.feedPos ?? 0) > this.feedCounter) this.feedCounter = chat.feedPos!;
    return true;
  }

  private restore(): void {
    if (this.persistPath === null) return;
    try {
      if (existsSync(this.persistPath)) {
        const lines = readFileSync(this.persistPath, 'utf8').split('\n');
        if (lines[lines.length - 1] === '') lines.pop();
        lines.forEach((line, i) => {
          let entry: {
            c?: ChatSummary;
            x?: string;
            f?: [string, ChatStatusFacts];
          };
          try {
            entry = parsePersisted(line) as typeof entry;
          } catch (err) {
            // A crash mid-append leaves one torn line, and only ever the last.
            if (i === lines.length - 1) {
              this.logger?.warn(
                { err },
                'chat-registry: skipped a torn last line of the chat index',
              );
              return;
            }
            throw err;
          }
          if (entry.c) {
            if (this.adopt(entry.c)) this.lines.c.set(entry.c.chatId, line);
          } else if (typeof entry.x === 'string') {
            this.chats.delete(entry.x);
            this.spawnedSet.delete(entry.x);
            this.facts.delete(entry.x);
            this.lines.c.delete(entry.x);
            this.lines.f.delete(entry.x);
          } else if (Array.isArray(entry.f) && typeof entry.f[1] === 'object') {
            this.facts.set(entry.f[0], restoredFacts(entry.f[1]));
            this.lines.f.set(entry.f[0], line);
          }
        });
        this.indexLines = lines.length;
        // Once per start, drop every superseded line.
        if (this.indexLines > this.chats.size + this.facts.size) {
          this.compact();
        }
      } else if (this.legacyPath && existsSync(this.legacyPath)) {
        const parsed = parsePersisted(readFileSync(this.legacyPath, 'utf8')) as {
          chats?: ChatSummary[];
        };
        for (const chat of parsed.chats ?? []) this.adopt(chat);
        for (const [chatId, row] of this.chats)
          this.lines.c.set(chatId, JSON.stringify({ c: row }));
        // Write the whole index now; the old file goes at the first flush.
        this.compact();
      }
      this.written = new Map(this.chats);
      this.writtenFacts = new Map(this.facts);
    } catch (err) {
      // NO FALLBACK: say so, then start empty rather than guess at a damaged file.
      this.chats.clear();
      this.spawnedSet.clear();
      this.facts.clear();
      this.lines.c.clear();
      this.lines.f.clear();
      this.logger?.warn(
        { err },
        'chat-registry: could not read the saved chat index; starting empty',
      );
    }
  }

  /**
   * Look at a host frame before any other reader does (the host link's event
   * gate). The facts it carries are applied here, and a host's `chat.state` is
   * passed on with the server's status on it, so every reader downstream sees
   * the status the server decided and never one a host concluded.
   */
  gate(event: WireEvent): WireEvent {
    this.observe(event);
    let out: WireEvent = event;
    if (event.type === 'chat.state') {
      const row = this.chats.get(event.chatId);
      if (row) {
        // Whatever a host put in these is not the server's word, so it goes.
        const { chatStatus: _status, ...facts } = event;
        void _status;
        out = {
          ...facts,
          ...(row.chatStatus ? { chatStatus: row.chatStatus } : {}),
          ...(row.feedPos !== undefined ? { feedPos: row.feedPos } : {}),
        };
      }
    }
    this.gated.add(out);
    return out;
  }

  /** A frame the gate passed on in a changed form: already applied, so the tap skips it. */
  markGated(event: WireEvent): void {
    this.gated.add(event);
  }

  /** Work the server itself holds for a chat keeps it running between turns. */
  setOwedWork(owed: (chatId: string) => boolean): void {
    this.owed = owed;
  }

  setReadMarks(marks: ReadMarkLookup): void {
    this.readMarks = marks;
  }

  /** The row as a surface reads it over REST: with the account's read mark. */
  withReadSeq(row: ChatSummary): ChatSummary & { readSeq?: number } {
    return this.readMarks ? { ...row, readSeq: this.readMarks.get(row.chatId) } : row;
  }

  /** A chat's read mark moved: its row changed, so the account feed carries it. */
  readMarkChanged(chatIds: readonly string[]): void {
    for (const id of chatIds) {
      const row = this.chats.get(id);
      if (row) this.chats.set(id, { ...row, feedPos: ++this.feedCounter });
    }
    this.markDirty();
  }

  /** Where account states come from: a chat stopped on a limit or a sign-in reads its status from the account it ran on. */
  setAccounts(opts: { state: AccountStateLookup }): void {
    this.accountState = opts.state;
  }

  /**
   * An account's state moved (signed out, out of credit, limited, signed in
   * again): work out again every chat whose status rests on its account. Tells
   * the status listeners of each that changed.
   */
  accountStatesChanged(): void {
    for (const [chatId, facts] of this.facts) {
      if (facts.host.owed === null && facts.host.failed === null) continue;
      this.applyFacts(chatId, facts, { tell: true, own: true });
    }
  }

  /**
   * Hear every status change a fact made on its own (a turn boundary, a
   * question): there is no host `chat.state` to carry those, so the caller
   * sends this one to surfaces.
   */
  onStatusChange(listener: (event: ChatStateEvent) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /**
   * Hear every tick in which chats moved between sections (archived, hidden,
   * snoozed, deleted, or in or out of a job's chats), however it came about:
   * one call with how many moved. Rows are not sent; a surface refetches.
   */
  onSectionsMoved(listener: (count: number) => void): void {
    this.chats.onMoved(listener);
  }

  /** The facts the status is derived from, for tests and diagnostics. */
  factsOf(chatId: string): ChatStatusFacts | undefined {
    return this.facts.get(chatId);
  }

  /**
   * Work the status out again after something outside the host's frames
   * changed (the server's queue emptied). Tells the listeners when it moved.
   */
  recompute(chatId: string): void {
    const facts = this.facts.get(chatId);
    if (facts) this.applyFacts(chatId, facts, { tell: true, own: true });
  }

  observe(event: WireEvent): void {
    if (this.gated.has(event)) return;
    if (event.type === 'folders.list') {
      this.syncedHosts.add(event.hostId);
    }
    if (event.type === 'host.chat_facts') {
      this.replaceHostFacts(event.hostId, event.chats, event.complete === true);
      return;
    }
    if (event.type === 'chat.spawned') {
      this.spawnedSet.add(event.chatId);
      const existing = this.chats.get(event.chatId);
      if (existing) return; // chat.state will keep it fresh
      this.markDirty();
      this.chats.set(event.chatId, {
        chatId: event.chatId,
        name: null,
        preview: null,
        goal: null,
        goalProgress: null,
        goalQueue: [],
        goalReminderEvery: null,
        goalCheckInEvery: null,
        lastGoal: null,
        reminder: null,
        statusSummary: null,
        statusKind: null,
        statusDeclared: null,
        pendingWake: null,
        todos: [],
        hostId: event.hostId,
        permissionMode: 'auto',
        folder: event.folder,
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        snoozedUntil: null,
        snoozeRecords: [],
        runningSince: null,
        hidden: false,
        lastUpdated: 0,
        lastUserActivity: 0,
        jobId: this.jobChatLinks?.get(event.chatId) ?? null,
        model: event.model ?? null,
        effort: null,
        // Nothing has reported on this chat's background work yet — unknown,
        // which is not the same as none.
        backgroundTasks: null,
        runningAgents: null,
        context: null,
        branches: [],
        activeBranchId: null,
        chatStatus: { state: 'idle', since: this.now() },
        feedPos: ++this.feedCounter,
      });
      if (!this.facts.has(event.chatId)) this.facts.set(event.chatId, emptyFacts());
      return;
    }
    if (event.type === 'chat.branches') {
      const chat = this.chats.get(event.chatId);
      if (!chat) return;
      this.chats.set(event.chatId, {
        ...chat,
        branches: event.branches,
        activeBranchId: event.activeBranchId,
      });
      this.markDirty();
      return;
    }
    if (event.type === 'chat.state') {
      if (!this.spawnedSet.has(event.chatId)) {
        // No prior chat.spawned — refuse to fabricate a row. Group 8 fix
        // (DX-M1): without this gate, a host-side rejected pin/archive
        // could still drive a row into existence.
        this.logger?.warn(
          { chatId: event.chatId, type: 'chat.state' },
          'chat-registry: ignoring chat.state for unspawned chat',
        );
        return;
      }
      const existing = this.chats.get(event.chatId);
      const status = event.status ?? existing?.status ?? 'active';
      const next: ChatSummary = {
        chatId: event.chatId,
        name: event.name ?? existing?.name ?? null,
        // Preview is captured once and never cleared: prefer the incoming value
        // but never let an absent/undefined event field wipe a known preview.
        preview: event.preview ?? existing?.preview ?? null,
        // The latest message CAN be absent, so only an ABSENT field (older host)
        // keeps the known value; the seq only ever moves forward.
        lastMessagePreview:
          event.lastMessagePreview !== undefined
            ? event.lastMessagePreview
            : (existing?.lastMessagePreview ?? null),
        lastSeq: Math.max(existing?.lastSeq ?? 0, event.lastSeq ?? 0),
        ...(Math.max(existing?.lastMessageSeq ?? -1, event.lastMessageSeq ?? -1) >= 0
          ? { lastMessageSeq: Math.max(existing?.lastMessageSeq ?? -1, event.lastMessageSeq ?? -1) }
          : {}),
        // Goal CAN be cleared (set to null), so `null` is a meaningful value —
        // only fall back to the existing goal when the field is absent (undefined).
        goal: event.goal !== undefined ? event.goal : (existing?.goal ?? null),
        goalProgress:
          event.goalProgress !== undefined ? event.goalProgress : (existing?.goalProgress ?? null),
        lastGoal: event.lastGoal !== undefined ? event.lastGoal : (existing?.lastGoal ?? null),
        goalQueue: event.goalQueue !== undefined ? event.goalQueue : (existing?.goalQueue ?? []),
        goalReminderEvery:
          event.goalReminderEvery !== undefined
            ? event.goalReminderEvery
            : (existing?.goalReminderEvery ?? null),
        goalCheckInEvery:
          event.goalCheckInEvery !== undefined
            ? event.goalCheckInEvery
            : (existing?.goalCheckInEvery ?? null),
        // Reminder CAN be cleared (set to null), so `null` is meaningful — only
        // fall back to the existing reminder when the field is absent (undefined).
        reminder: event.reminder !== undefined ? event.reminder : (existing?.reminder ?? null),
        // A status summary CAN clear, so `null` is meaningful — only keep the
        // existing value when the field is absent (undefined).
        statusSummary:
          event.statusSummary !== undefined
            ? event.statusSummary
            : (existing?.statusSummary ?? null),
        statusKind:
          event.statusKind !== undefined ? event.statusKind : (existing?.statusKind ?? null),
        statusDeclared:
          event.statusDeclared !== undefined
            ? event.statusDeclared
            : (existing?.statusDeclared ?? null),
        // A pending wake CAN clear (fired / cancelled), so `null` is meaningful —
        // only keep the existing value when the field is absent (undefined).
        pendingWake:
          event.pendingWake !== undefined ? event.pendingWake : (existing?.pendingWake ?? null),
        // The task list CAN empty (the agent completed it, or the user deleted
        // every item), so `[]` is meaningful — only keep the existing list when
        // the field is absent (undefined).
        todos: event.todos !== undefined ? event.todos : (existing?.todos ?? []),
        hostId: existing?.hostId ?? event.hostId ?? '',
        permissionMode: event.permissionMode,
        folder: event.folder ?? existing?.folder ?? '',
        status,
        ...lifecycleStamps(existing, status, this.now()),
        ...(existing?.messageCount !== undefined ? { messageCount: existing.messageCount } : {}),
        pinned: event.pinned ?? existing?.pinned ?? false,
        // Unpinning sends `null`, which is meaningful — only keep the existing
        // value when the field is absent (undefined).
        pinnedAt: event.pinnedAt !== undefined ? event.pinnedAt : (existing?.pinnedAt ?? null),
        disabled: event.disabled ?? existing?.disabled ?? false,
        // A snooze CAN clear (unsnoozed / woken), so `null` is meaningful — only
        // keep the existing value when the field is absent (undefined).
        snoozedUntil:
          event.snoozedUntil !== undefined ? event.snoozedUntil : (existing?.snoozedUntil ?? null),
        snoozeRecords: event.snoozeRecords ?? existing?.snoozeRecords ?? [],
        snoozeShown: event.snoozeShown ?? existing?.snoozeShown ?? false,
        runningSince:
          event.runningSince !== undefined ? event.runningSince : (existing?.runningSince ?? null),
        hidden: event.hidden ?? existing?.hidden ?? false,
        lastUpdated: event.lastUpdated,
        // Back-compat: an older host never sends the field, so fall back to
        // the last known value and, failing that, to `lastUpdated` — no worse
        // than the sort behaviour before this field existed. `||`, not `??`:
        // the `chat.spawned` row seeds this at `0` as a placeholder (same as
        // `lastUpdated`), and `0` is never a real epoch — falling through to
        // `lastUpdated` the first time a real `chat.state` lands (even one
        // omitting the field) is what we want, and `??` would treat that
        // placeholder `0` as a known value and get stuck on it.
        lastUserActivity: event.lastUserActivity || existing?.lastUserActivity || event.lastUpdated,
        ...((event.createdAt ?? existing?.createdAt) !== undefined
          ? { createdAt: (event.createdAt ?? existing?.createdAt) as number }
          : {}),
        // jobId is set once, at spawn time, and never changes — chat.state
        // carries no jobId field, so it always just carries the existing value
        // forward.
        jobId: existing?.jobId ?? null,
        // Server-owned links (spec/04 § Provider switches): a host never sends them.
        ...(existing?.continuedFrom !== undefined ? { continuedFrom: existing.continuedFrom } : {}),
        ...(existing?.continuedIn !== undefined ? { continuedIn: existing.continuedIn } : {}),
        ...(existing?.spawnLocalId !== undefined ? { spawnLocalId: existing.spawnLocalId } : {}),
        // spec/04 § Model — a chat's model CAN change mid-chat, and `chat.state`
        // is how the change travels, so take the event's value when it carries
        // one. Absence means "unchanged" (an older host never sends the
        // field), not "no model", so the existing value is carried forward
        // rather than being wiped to null.
        model: event.model !== undefined ? event.model : (existing?.model ?? null),
        // spec/04 § Effort — same absent-means-unchanged rule as `model`.
        effort: event.effort !== undefined ? event.effort : (existing?.effort ?? null),
        // spec/02 § Background task completions. `0` is meaningful (the last
        // task finished), so only an ABSENT field carries the known value
        // forward — a host too old to count them must not be read as
        // reporting none.
        backgroundTasks:
          event.backgroundTasks !== undefined
            ? event.backgroundTasks
            : (existing?.backgroundTasks ?? null),
        runningAgents:
          event.runningAgents !== undefined
            ? event.runningAgents
            : (existing?.runningAgents ?? null),
        context: event.context !== undefined ? event.context : (existing?.context ?? null),
        ...(event.session !== undefined
          ? { session: event.session }
          : existing?.session !== undefined
            ? { session: existing.session }
            : {}),
        branches: existing?.branches ?? [],
        activeBranchId: existing?.activeBranchId ?? null,
        ...(existing?.chatStatus ? { chatStatus: existing.chatStatus } : {}),
        feedPos: ++this.feedCounter,
      };
      this.chats.set(event.chatId, next);
      this.turnDetails.set(event.chatId, {
        ...(event.turnOrigin !== undefined ? { turnOrigin: event.turnOrigin } : {}),
        ...(event.stoppedBy !== undefined ? { stoppedBy: event.stoppedBy } : {}),
        ...(event.turnSummary !== undefined ? { turnSummary: event.turnSummary } : {}),
      });
      // This frame is the host's own word for the chat; it reaches surfaces itself.
      this.applyFacts(event.chatId, this.facts.get(event.chatId) ?? emptyFacts(), { tell: false });
      this.markDirty();
      return;
    }
    if (event.type === 'chat.stopped') {
      if (!this.spawnedSet.has(event.chatId)) {
        this.logger?.warn(
          { chatId: event.chatId, type: 'chat.stopped' },
          'chat-registry: ignoring chat.stopped for unspawned chat',
        );
        return;
      }
      // No-op for now; the host emits chat.state with the new activity.
      return;
    }
    if (event.type === 'chat.error') {
      // Spawn-time errors mean the chat never came into existence — clear
      // any phantom row and forget the spawn marker.
      if (SPAWN_TIME_ERROR_CODES.has(event.error.code)) {
        this.readMarks?.forget(event.chatId);
        this.chats.delete(event.chatId);
        this.spawnedSet.delete(event.chatId);
        this.facts.delete(event.chatId);
        this.markDirty();
      }
      return;
    }
  }

  /**
   * Seed the registry from the host's snapshot. Called once on server
   * startup so REST surfaces don't see an empty list while the host's
   * chat_state is in fact populated. Each entry is treated as a fully-
   * spawned chat (the host wouldn't return it otherwise).
   */
  seed(snapshot: Iterable<ChatSummary>): void {
    for (const c of snapshot) {
      this.spawnedSet.add(c.chatId);
      this.chats.set(c.chatId, c);
    }
    this.markDirty();
  }

  ids(): IterableIterator<string> {
    return this.chats.keys();
  }

  get(chatId: string): ChatSummary | undefined {
    return this.chats.get(chatId);
  }

  /** Whether this host has re-announced its chats since the server started. */
  hasSynced(hostId: string): boolean {
    return this.syncedHosts.has(hostId);
  }

  /**
   * Store a chat's facts and derive its status from them (spec/12 § Chat
   * status). Returns the chat's `chat.state` when anything a surface draws
   * moved, and tells the status listeners when `tell` is set. A change outside
   * the allowed transitions is applied and logged as a fault, unless it is the
   * server's own (`own`), which only ever makes allowed ones.
   */
  private applyFacts(
    chatId: string,
    facts: ChatStatusFacts,
    opts: { tell: boolean; own?: boolean },
  ): ChatStateEvent | null {
    this.facts.set(chatId, facts);
    this.markDirty();
    const row = this.chats.get(chatId);
    if (!row) return null;
    const owed = this.owed(chatId);
    const target = deriveStatus(
      facts,
      owed,
      this.accountState,
      row.hostId !== undefined ? this.awayOf(row.hostId) : null,
    );
    const prev = row.chatStatus;
    if (prev && opts.own !== true && !isAllowedTransition(prev.state, target.state)) {
      this.logger?.warn(
        { chatId, from: prev.state, to: target.state },
        'chat-registry: a status change outside the allowed transitions',
      );
    }
    const chatStatus = nextStatus(prev ?? null, target, this.now());
    if (JSON.stringify(prev) === JSON.stringify(chatStatus)) return null;
    const next: ChatSummary = {
      ...row,
      chatStatus,
      feedPos: ++this.feedCounter,
    };
    this.chats.set(chatId, next);
    const event = this.stateEventOf(next);
    if (opts.tell) {
      for (const listener of this.statusListeners) {
        try {
          listener(event);
        } catch (err) {
          this.logger?.warn({ err, chatId }, 'chat-registry: a status listener threw');
        }
      }
    }
    return event;
  }

  /**
   * A host went or its way of being away changed (spec/12 § Chat status): every
   * chat of the host reads its status again, from the facts it keeps and
   * where `awayOf` says the host is. Returns the `chat.state` of each chat that
   * changed, for the caller to broadcast.
   */
  hostAwayChanged(hostId: string): ChatStateEvent[] {
    const events: ChatStateEvent[] = [];
    for (const [chatId, row] of this.chats) {
      if (row.hostId !== hostId) continue;
      const event = this.applyFacts(chatId, this.facts.get(chatId) ?? emptyFacts(), {
        tell: false,
        own: true,
      });
      if (event) events.push(event);
    }
    return events;
  }

  private awayOf: (hostId: string) => AwayHost | null = () => null;
  /** Where the status reads whether a chat's host is away; HostAway is the one owner. */
  setHostAway(awayOf: (hostId: string) => AwayHost | null): void {
    this.awayOf = awayOf;
  }

  /** Whether the host is away right now (restarting or offline), as HostAway states it. */
  isHostAway(hostId: string): boolean {
    return this.awayOf(hostId) !== null;
  }

  /**
   * A host's snapshot: each chat named takes its facts whole and the host is
   * speaking for it again. With `complete` the host named every chat it holds
   * work for, so any other chat of that host is at rest.
   */
  private replaceHostFacts(
    hostId: string,
    chats: readonly HostChatFacts[],
    complete: boolean,
  ): void {
    const named = new Map(chats.map(({ chatId, ...host }) => [chatId, host]));
    if (complete) {
      for (const [chatId, row] of this.chats) {
        if (row.hostId === hostId && !named.has(chatId)) named.set(chatId, AT_REST);
      }
    }
    for (const [chatId, host] of named) {
      if (!this.chats.has(chatId)) continue;
      const facts = factsOnHostSnapshot(this.facts.get(chatId) ?? emptyFacts(), host);
      this.applyFacts(chatId, facts, { tell: true });
      const owner = this.chats.get(chatId)?.hostId ?? hostId;
      for (const listener of this.hostFactsListeners) listener(chatId, owner);
    }
  }

  private readonly hostFactsListeners = new Set<(chatId: string, hostId: string) => void>();
  /** Hear each chat whose facts a host snapshot just replaced. */
  onHostFacts(listener: (chatId: string, hostId: string) => void): void {
    this.hostFactsListeners.add(listener);
  }

  /**
   * The chats a host's outage mattered to: one with a turn in flight or a
   * message held for it, or a live chat touched since `activeSince`. A chat
   * nobody has used for a day gets no line about a gap it did not feel.
   */
  chatsTouchedByOutage(hostId: string, activeSince: number): string[] {
    const ids: string[] = [];
    for (const [chatId, row] of this.chats) {
      if (row.hostId !== hostId) continue;
      const facts = this.facts.get(chatId);
      const inFlight = facts !== undefined && (isMidTurn(facts) || this.owed(chatId));
      const live = row.status === 'active' && row.lastUpdated >= activeSince;
      if (inFlight || live) ids.push(chatId);
    }
    return ids;
  }

  /** chatIds on this host with a turn in flight or a question open. */
  midTurnChatIds(hostId: string): string[] {
    const ids: string[] = [];
    for (const [chatId, row] of this.chats) {
      const facts = this.facts.get(chatId);
      if (row.hostId === hostId && facts && isMidTurn(facts)) ids.push(chatId);
    }
    return ids;
  }

  /**
   * A message the server held for this chat's offline host expired undelivered
   * (spec/12 § Host-offline UX). The chat reads failed, with the reason and the
   * words, until a turn starts in it again. This is the server's own fact, and
   * the one way a chat goes from `queued_offline` to `failed`. Returns the
   * `chat.state` to broadcast, or null for a chat the registry does not know.
   */
  markHeldExpired(chatId: string, message: string): ChatStateEvent | null {
    if (!this.chats.has(chatId)) return null;
    const facts = this.facts.get(chatId) ?? emptyFacts();
    return this.applyFacts(chatId, { ...facts, heldExpired: message }, { tell: false, own: true });
  }

  /** The account feed's latest position (spec/03 § Account feed). */
  feedPosition(): number {
    return this.feedCounter;
  }

  /** Every chat whose row changed after `after`, oldest change first. */
  changedSince(after: number): ChatSummary[] {
    return [...this.chats.values()]
      .filter((c) => (c.feedPos ?? 0) > after)
      .sort((a, b) => (a.feedPos ?? 0) - (b.feedPos ?? 0));
  }

  /** The chat's whole list entry as a `chat.state`, or null when unknown. */
  stateEventFor(chatId: string): ChatStateEvent | null {
    const row = this.chats.get(chatId);
    return row ? this.stateEventOf(row) : null;
  }

  /** The `chat.state` a surface needs to draw this row as the server holds it. */
  private stateEventOf(next: ChatSummary): ChatStateEvent {
    // The turn this state belongs to, as its host last described it: a status
    // change a fact made (the turn ending) speaks for that turn like the host's
    // own frame does (spec/09 § Whose turn it was, § What the message says).
    const turn = this.turnDetails.get(next.chatId);
    return {
      ...(turn ?? {}),
      type: 'chat.state',
      chatId: next.chatId,
      hostId: next.hostId,
      permissionMode: next.permissionMode,
      status: next.status,
      lastUpdated: next.lastUpdated,
      name: next.name,
      preview: next.preview,
      ...(next.lastMessagePreview !== undefined
        ? { lastMessagePreview: next.lastMessagePreview }
        : {}),
      ...((next.lastSeq ?? 0) > 0 ? { lastSeq: next.lastSeq } : {}),
      ...(next.lastMessageSeq !== undefined ? { lastMessageSeq: next.lastMessageSeq } : {}),
      ...(this.readMarks ? { readSeq: this.readMarks.get(next.chatId) } : {}),
      // `folder` on the wire is min(1); a spawned chat always has one, but guard
      // against an empty mirror value so `decode()` never rejects the frame.
      ...(next.folder ? { folder: next.folder } : {}),
      pinned: next.pinned,
      pinnedAt: next.pinnedAt,
      snoozedUntil: next.snoozedUntil,
      snoozeRecords: next.snoozeRecords,
      ...(next.snoozeShown !== undefined ? { snoozeShown: next.snoozeShown } : {}),
      runningSince: next.runningSince,
      hidden: next.hidden,
      ...(next.chatStatus ? { chatStatus: next.chatStatus } : {}),
      ...(next.feedPos !== undefined ? { feedPos: next.feedPos } : {}),
      goal: next.goal,
      goalProgress: next.goalProgress,
      lastGoal: next.lastGoal,
      goalQueue: next.goalQueue,
      goalReminderEvery: next.goalReminderEvery,
      goalCheckInEvery: next.goalCheckInEvery,
      reminder: next.reminder,
      statusSummary: next.statusSummary,
      statusKind: next.statusKind,
      statusDeclared: next.statusDeclared,
      todos: next.todos,
      pendingWake: next.pendingWake,
      ...(next.model ? { model: next.model } : {}),
      effort: next.effort,
      ...(typeof next.backgroundTasks === 'number'
        ? { backgroundTasks: next.backgroundTasks }
        : {}),
      ...(typeof next.runningAgents === 'number' ? { runningAgents: next.runningAgents } : {}),
      context: next.context,
      ...(next.session !== undefined ? { session: next.session } : {}),
      disabled: next.disabled,
      lastUserActivity: next.lastUserActivity,
      ...(next.createdAt !== undefined ? { createdAt: next.createdAt } : {}),
      ...(next.continuedFrom !== undefined ? { continuedFrom: next.continuedFrom } : {}),
      ...(next.continuedIn !== undefined ? { continuedIn: next.continuedIn } : {}),
      ...(next.archivedAt !== undefined ? { archivedAt: next.archivedAt } : {}),
      ...(next.deletedAt !== undefined ? { deletedAt: next.deletedAt } : {}),
      ...(next.messageCount !== undefined ? { messageCount: next.messageCount } : {}),
    };
  }

  /**
   * Record that `newChatId` continues `oldChatId` (spec/04 § Provider
   * switches, § Moving to another host): the new chat's `continuedFrom` and
   * the old one's `continuedIn`. Returns the `chat.state` of each row that
   * changed, for the caller to broadcast. A chat the mirror does not hold is
   * an error: the link is only made for two chats the server knows.
   */
  linkContinuation(newChatId: string, oldChatId: string): ChatStateEvent[] {
    const fresh = this.chats.get(newChatId);
    const old = this.chats.get(oldChatId);
    if (!fresh) throw new Error(`linkContinuation: unknown chat ${newChatId}`);
    if (!old) throw new Error(`linkContinuation: unknown chat ${oldChatId}`);
    const nextFresh: ChatSummary = {
      ...fresh,
      continuedFrom: oldChatId,
      feedPos: ++this.feedCounter,
    };
    const nextOld: ChatSummary = { ...old, continuedIn: newChatId, feedPos: ++this.feedCounter };
    this.chats.set(newChatId, nextFresh);
    this.chats.set(oldChatId, nextOld);
    this.markDirty();
    return [this.stateEventOf(nextFresh), this.stateEventOf(nextOld)];
  }

  /** The chat a spawn naming `localId` made, if it has been made. */
  chatForSpawnLocalId(localId: string): ChatSummary | undefined {
    const chatId = this.spawnLocalIds.get(localId);
    return chatId === undefined ? undefined : this.chats.get(chatId);
  }

  /** Remember that `chatId` was spawned under `localId`. */
  recordSpawnLocalId(chatId: string, localId: string): void {
    const chat = this.chats.get(chatId);
    if (!chat) throw new Error(`recordSpawnLocalId: unknown chat ${chatId}`);
    this.chats.set(chatId, { ...chat, spawnLocalId: localId });
    this.spawnLocalIds.set(localId, chatId);
    this.markDirty();
  }

  /**
   * The chat's host was replaced (spec/11 § Replacing a host). `hostId` is
   * otherwise fixed at `chat.spawned` for the chat's life, and it is what
   * routes every later frame for the chat, so a replacement is the one thing
   * that changes it. Returns the row's new `chat.state` to broadcast; null if
   * unknown.
   */
  rehome(chatId: string, hostId: string, folder: string): ChatStateEvent | null {
    const existing = this.chats.get(chatId);
    if (!existing) return null;
    const next: ChatSummary = { ...existing, hostId, folder, feedPos: ++this.feedCounter };
    this.chats.set(chatId, next);
    this.markDirty();
    return this.stateEventOf(next);
  }

  /** Every chat the server holds for this host, whatever its status. */
  chatsOnHost(hostId: string): ChatSummary[] {
    return [...this.chats.values()].filter((c) => c.hostId === hostId);
  }

  /** Remove a chat row from the registry mirror. The host remains source of
   *  truth for the on-disk transcript. */
  remove(chatId: string): void {
    const localId = this.chats.get(chatId)?.spawnLocalId;
    if (localId !== undefined) this.spawnLocalIds.delete(localId);
    this.readMarks?.forget(chatId);
    this.chats.delete(chatId);
    this.spawnedSet.delete(chatId);
    this.facts.delete(chatId);
    this.markDirty();
  }

  /**
   * Optimistically flip a chat's mirror status to `deleted` (soft-delete) or
   * back to `active` (restore) so the REST active/deleted lists update the
   * instant the DELETE / restore route runs, without waiting for the host's
   * `chat.state` echo (which reconciles it identically). No-op if unknown.
   * spec/04 § Lifecycle.
   */
  setDeleted(chatId: string, deleted: boolean): void {
    const existing = this.chats.get(chatId);
    if (!existing) return;
    const status = deleted ? 'deleted' : 'active';
    const { archivedAt: _a, deletedAt: _d, ...rest } = existing;
    this.chats.set(chatId, {
      ...rest,
      status,
      ...lifecycleStamps(existing, status, this.now()),
    });
    this.markDirty();
  }

  /** The record now holds `count` user and assistant messages for the chat. */
  setMessageCount(chatId: string, count: number): void {
    const existing = this.chats.get(chatId);
    if (!existing || existing.messageCount === count) return;
    this.chats.set(chatId, { ...existing, messageCount: count, feedPos: ++this.feedCounter });
    this.markDirty();
  }

  /**
   * The chats a query's section and filters select, unordered (`text` is
   * matched against the record, not the index). Order them with `rankOf`.
   */
  list(query: ChatQuery): ChatSummary[] {
    const rows: ChatSummary[] = [];
    for (const c of this.chats.values()) if (matches(c, query, this)) rows.push(c);
    return rows;
  }

  /**
   * True when `chat` is snoozed right now and out of sight (spec/04 § Snooze): derived from the
   * clock on every call, so a snooze that lapsed while nothing was listening is already over,
   * and a snoozed chat that needs the user counts as active.
   */
  isSnoozed(chat: ChatSummary): boolean {
    return (
      chat.snoozedUntil !== null &&
      chat.snoozedUntil > this.now() &&
      chat.status === 'active' &&
      chat.snoozeShown !== true
    );
  }

  /** `isSnoozed` for a chat named by id; a chat the server does not know is not snoozed. */
  isChatSnoozed(chatId: string): boolean {
    const chat = this.chats.get(chatId);
    return chat !== undefined && this.isSnoozed(chat);
  }

  /**
   * The folder roster (spec/04 § Folders → Folder roster): one row per distinct
   * folder across every NON-DELETED chat — archived and snoozed included —
   * carrying that folder's most-recent chat's `lastUpdated` and the host it
   * lives on. Most-recent-first.
   *
   * Served separately from `list()` because the sidebar's "Recent projects"
   * must include folders whose chats are ALL archived, while the cold-start
   * roster deliberately excludes archived chats to stay small. This is
   * O(folders), so it stays small however many archived chats accumulate.
   *
   * Special threads never contribute — Manager are pinned UI
   * surfaces, not projects you would start a chat in (spec/06, and matching
   * `chatGroups.ts`'s own exclusion on the web side).
   */
  folders(): Array<{ folder: string; hostId: string; lastUpdated: number }> {
    const byFolder = new Map<string, { folder: string; hostId: string; lastUpdated: number }>();
    for (const c of this.chats.values()) {
      if (isReservedSpecialThread(c.chatId)) continue;
      // A soft-deleted chat stops contributing, exactly as on the web side —
      // deleting the last chat in a folder DOES retire the folder, archiving it
      // does not.
      if (c.status === 'deleted') continue;
      if (!c.folder) continue;
      const existing = byFolder.get(c.folder);
      if (existing && existing.lastUpdated >= c.lastUpdated) continue;
      byFolder.set(c.folder, {
        folder: c.folder,
        hostId: c.hostId,
        lastUpdated: c.lastUpdated,
      });
    }
    // Deterministic tiebreaker on folder path, so two folders that tie on
    // recency don't reorder between calls (same rule as `chatGroups.ts`).
    return Array.from(byFolder.values()).sort(
      (a, b) => b.lastUpdated - a.lastUpdated || a.folder.localeCompare(b.folder),
    );
  }

  size(): number {
    return this.chats.size;
  }
}

/**
 * `archivedAt` and `deletedAt` for a row that takes `status`: stamped now when a
 * chat the server already held enters the status, kept while it stays, absent
 * otherwise. A row that only `chat.spawned` made (`lastUpdated` 0) has reported
 * no status yet, so the first it reports is how the server finds the chat, not a
 * change.
 */
function lifecycleStamps(
  existing: ChatSummary | undefined,
  status: ChatSummary['status'],
  now: number,
): Pick<ChatSummary, 'archivedAt' | 'deletedAt'> {
  const stamp = (kind: 'archived' | 'deleted', held: number | undefined): number | undefined => {
    if (status !== kind) return undefined;
    if (existing === undefined || existing.lastUpdated === 0) return undefined;
    return existing.status === kind ? held : now;
  };
  const archivedAt = stamp('archived', existing?.archivedAt);
  const deletedAt = stamp('deleted', existing?.deletedAt);
  return {
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}
