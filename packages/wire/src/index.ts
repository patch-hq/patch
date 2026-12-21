// @patch/wire — shared wire-protocol types, schemas, and codec.
//
// See spec/03-wire-protocol.md for the full event catalogue.
// Per spec/18-tech-stack.md: pure TS, zero runtime deps beyond zod.

import type { LoopLagSummary } from './loop-lag.js';
import type { CompatVerdict } from './compat-verdict.js';
export type { LoopLagSummary } from './loop-lag.js';
export { formatBytes } from './format-bytes.js';
export { stripMarkdown } from './strip-markdown.js';
export * from './archive-cancelled.js';
export { pickHost, type NamedHost } from './pick-host.js';

/**
 * The protocol hosts and the server speak to each other. Version 15: `patch.list_chats.request` takes `limit` and `cursor` and its response names the `next` page; a request without `limit` is answered with one capped page and no `next`, so a peer below 15 never meets a field it does not know. Version 14: a job's fire says what it is as typed fields of its `source` (`name`, `autonomy`, `event`), also on `chat.spawn_request`, and its message is only the job's prompt; the host puts the autonomy prompt and the request in front of and after it for the agent, and draws the row from the typed line, so a host below 14 is sent the whole text it reads instead. Version 13: a host takes a message straight into the agent it is running and says what it holds waiting (`chat.queued`, `chat.dequeued`), and cancels, edits or sends one now on `chat.unqueue_request`, `chat.edit_queued_request` and `chat.promote_request` (which carry `forSurfaceId`, and are answered by `chat.dequeued` or `chat.queue_refused`); the server hands such a host every message at once and keeps its queue only for a host that is away or short of memory, and for a host below 13. Version 12: the server renews surface credentials and registers device keys (`POST /api/auth/renew`, `POST /api/auth/device-key`) and states its protocol on `auth.expired` (`RENEWAL_PROTOCOL`). Version 11: a chat's goals are one set (`chat.state.goalSet`, `chat.goal_request.goals`, a job's `goals`) and a goal's story is a typed `goal` line, so a peer reading the old `goal` fields would show no goal, and cross-chat calls (`patch.send_to`, `patch.stop`, `patch.spawn`) always carry a `requestId` and always go through the server, which routes them to the owning host even when that is the caller's own; a send carries `goal` and `confirmArchived`, a spawn carries `goal`, `hidden`, `name` and `permissionMode`, and a held message carries `goal`. Version 10: Secrets are gone (`secrets.list`, `secrets.updated` and the secret set and delete requests), an MCP server's token is the account's (`mcpTokens`, `host.handoff` carries a host's), and a provider key check carries no prose. Version 9: the account shares its MCP servers, Claude Code settings and memories (`settings.snapshot` carries the first two; `host.handoff`, `host.memory_sync`, `host.memory_up` and `memory.changes` carry the migration and the memories), and the per-host `claude_settings.*`, `host.claude_settings_set`, `host.claude_memory_*` and `patch.tool_log.entry` are gone. Version 8: no host adoption (`settings.adopt.*`, `patch.chat_adopt.*`, `patch.folders_check.*`), and a host report no longer carries `permissionOverrides`, `strayProcesses` or `lastDisconnect`, which an older server requires. Version 7: a snoozed chat that needs the user is shown (`chat.state.snoozeShown`) and the server tells the host what its queue holds (`chat.queue_held`), so a host that ends a snooze on its own reading would go quiet against an older server. Version 6: ChatGPT and ACP accounts carry `auto`; the ACP strategy is one per agent. Version 5: a turn failure is stated by the provider (`chat.error` carries `provider`, `turn_stopped` says the process ended without a result), and there is no `interrupted` chat state, `interrupted` fact or `autoContinueInterrupted` setting. Version 4: a chat's running work is one list (`chat.running`, stopped by `chat.running_stop`), replacing `chat.delegate_update` and the watch and stray-process list requests. Version 3: hosts send each chat's status facts whole (`host.chat_facts`). Version 2: a numbered,
 * persisted inbox per host (`host.inbox`), the outbox as the only transcript
 * path, and no per-feature flags in `auth.ok`. A peer below the minimum is told
 * to update and dropped; nothing older is spoken.
 */
export const WIRE_PROTOCOL_VERSION = 15;
/** The first protocol whose hosts read a job's `source` fields; below it the server sends the whole text. */
export const TYPED_JOB_PROTOCOL = 14;
/** The first protocol whose hosts take a message straight into a running agent. */
export const SESSION_HOST_PROTOCOL = 13;
export const MIN_HOST_PROTOCOL = 11;
export const MIN_SERVER_PROTOCOL = 11;
/**
 * The oldest protocol a surface (web, desktop, phone) may speak. A surface's
 * `hello` states its protocol; one that states none predates the field and is
 * taken as 3. Below this the server answers `CLOSE_CLIENT_TOO_OLD` and the
 * surface updates itself.
 *
 * Raising any minimum is what lets a change break older builds: the wire
 * compatibility contract (`compat/contract.json`, spec/03 § Compatibility
 * contract) is reset only when the lowest of them rises.
 */
export const MIN_SURFACE_PROTOCOL = 11;

// Server healthz response — kept here because it's the one shape every
// surface needs even before WS auth, and putting it next to the wire types
// avoids a second tiny shared package.
export interface HealthzResponse {
  ok: true;
  version: string;
  gitSha: string;
  /**
   * The process's event-loop stalls over the last `windowMs` (spec/07 § A
   * dropped call comes back). A stalled loop answers nothing, so a high
   * `maxMs` is why calls start late and links drop.
   */
  loopLag: LoopLagSummary;
}

// ---------------------------------------------------------------------------
// Version + update reporting (`GET /api/version`, spec/11 § Version reporting)
//
// Patch ships as five independently-deployable layers (server, host, web SPA,
// desktop shell, Android app) down two unrelated delivery paths. Nothing used to
// report more than the server's own sha, which is how prod once served an 8-day
// -old SPA while /api/healthz reported the newest commit. These shapes make every
// layer's provenance — and any disagreement between them — explicit.

/** Provenance of one built layer. `null` fields mean "not reported", never "ok". */
export interface LayerBuild {
  /** Semver, monotonic per commit (e.g. `0.1.317`). */
  version: string;
  /** Short git sha, or null when the layer predates build stamping. */
  gitSha: string | null;
  /** ISO instant the layer was built, or null when not stamped. */
  builtAt: string | null;
}

/** The SPA the server is serving right now. */
export interface WebLayer extends LayerBuild {
  /** Content-hashed entry bundle, e.g. `assets/index-C4eo04Yz.js`. */
  bundle: string;
  /** ISO instant this SPA was published onto the box (mtime of its index.html). */
  deployedAt: string;
  /**
   * Newest commit touching server-side code as of this SPA's build. The server
   * compares its OWN sha to this instead of to `gitSha`: a web-only release makes the
   * shas differ while the code does not, and flagging that produced a drift warning
   * nobody could act on. Null when the SPA predates this field.
   */
  expectedServerSha: string | null;
}

/** A build published for download/update, as opposed to one that's running. */
export interface PublishedLayer extends LayerBuild {
  /** ISO instant the artifact was published. */
  publishedAt: string;
  /** Where a client fetches it. */
  url: string;
}

/** What a connected client reported about itself at hello time. */
export interface ClientBuild extends LayerBuild {
  surfaceId: string;
  surfaceKind: string;
  online: boolean;
  /** ISO instant of its last heartbeat. */
  lastSeenAt: string;
}

/**
 * A disagreement between layers that a human should act on. Surfaced verbatim by
 * the update panel — the whole point is that drift is loud, not inferred.
 */
export interface VersionDrift {
  /** Machine-readable kind, e.g. `web-behind-server`, `surface-behind-deployed`. */
  kind: string;
  /** One-line human explanation, e.g. "the deployed SPA is 12 commits behind the server". */
  detail: string;
  /** What the user should do about it, e.g. "run: pnpm ship web". */
  remedy: string;
}

/**
 * Narrow an untrusted `GET /api/version` body to a `VersionReport`, throwing when
 * it isn't one.
 *
 * The panel must not render a partial report: a body missing `drift` would either
 * crash the page or — worse, if we defaulted it to `[]` — silently claim every
 * layer agrees. A malformed response is a real failure and belongs in the panel's
 * error state. NO FALLBACK: we validate the fields the panel depends on rather than
 * coercing them.
 */
export function assertVersionReport(body: unknown): VersionReport {
  const bad = (why: string): never => {
    throw new Error(`malformed /api/version response: ${why}`);
  };
  if (typeof body !== 'object' || body === null) return bad('not an object');
  const r = body as Partial<VersionReport>;
  if (typeof r.checkedAt !== 'string') return bad('missing checkedAt');
  if (typeof r.server !== 'object' || r.server === null) return bad('missing server');
  if (typeof r.server.version !== 'string') return bad('missing server.version');
  if (!Array.isArray(r.drift)) return bad('missing drift');
  if (!Array.isArray(r.clients)) return bad('missing clients');
  // A partial response must reach the panel's error state rather than render as
  // "all layers agree" — an absent host roster would read as "no hosts".
  if (!Array.isArray(r.hosts)) return bad('missing hosts');
  return r as VersionReport;
}

/** `GET /api/server`: the machine the server runs on and the folder holding its data. `dataBytes` is absent when the folder could not be measured. */
export interface ServerInfo {
  version: string;
  machine: string;
  dataDir: string;
  dataBytes?: number;
  backup?: BackupStatus;
}

/** Where scheduled backups go and how the last ones fared (Settings → Server). */
export interface BackupStatus {
  enabled: boolean;
  directory: string;
  /** The backups sit inside the data folder, so they do not survive losing that disk. */
  onDataDisk: boolean;
  /** ISO instant of the last verified snapshot; absent before the first. */
  lastSuccessAt?: string;
  lastFailure?: { at: string; message: string };
}

export interface VersionReport {
  /** ISO instant this report was generated — the panel's "last checked". */
  checkedAt: string;
  /**
   * The server answering this request. `serverSha` is the newest commit touching
   * server-side code as of its build — the value the SPA's `expectedServerSha` is
   * compared against. Null on an unstamped build.
   */
  server: LayerBuild & { startedAt: string; serverSha: string | null };
  /**
   * Where Patch stands against the release channel, under the one account-wide
   * auto-update switch: the newest release on offer (null when none was seen),
   * whether the switch is on, and whether an "Update everything" is under way.
   * Absent from servers older than the switch.
   */
  release?: {
    available: string | null;
    /** The channel the server follows; absent from servers older than the channel setting. */
    channel?: 'stable' | 'dev' | 'off';
    autoUpdate: boolean;
    updating: boolean;
  };
  /** The SPA mounted by this server, or null when none is mounted. */
  web: WebLayer | null;
  /**
   * The host, from its authenticated link, or null when it has never
   * connected. RETAINED for the single-host panel; `hosts` is the per-host
   * truth now that an account has several.
   */
  daemon: (LayerBuild & { online: boolean }) | null;
  /**
   * Every registered host and the build it is actually on (spec/11: "the
   * host layer can differ from host to host"). Reporting one `daemon` made
   * drift BETWEEN hosts invisible — five hosts on one version and four on
   * another looked like universal agreement. A host that has never reported
   * a build has nulls: unknown reads as unknown, never as "same as the rest".
   */
  hosts: {
    hostId: string;
    hostName: string | null;
    online: boolean;
    version: string | null;
    gitSha: string | null;
    builtAt: string | null;
    /** The server's verdict on this host; absent from a server that predates it, or for a host with no version. */
    compat?: CompatVerdict;
  }[];
  /** Newest desktop shell on the update feed, or null when nothing is published. */
  desktop: PublishedLayer | null;
  /** Newest Android build published for download, or null when nothing is published. */
  android: PublishedLayer | null;
  /** Every client that has connected and reported a build. */
  clients: ClientBuild[];
  /** Empty when every layer agrees. */
  drift: VersionDrift[];
}

export * from './agent-return.js';
export * from './chat-send.js';
export * from './delay.js';
export * from './not-reached.js';
export * from './until-answered.js';
export * from './events.js';
export * from './call-sound-volume.js';
export * from './decisions.js';
export * from './screen-control.js';
export * from './credential-verdict.js';
export * from './chat-search-view.js';
export * from './call-model.js';
export * from './call-legacy.js';
export * from './memories.js';
export * from './server-move.js';
export * from './ownSettings.js';
export * from './reminder-cadence.js';
export * from './meeting.js';
// A chat's own history log, kept independently of any harness (spec/04 § History).
export * from './chatLog.js';
export * from './branch-root.js';
export * from './branch-track.js';
export * from './branch-points.js';
export * from './ask-user-question.js';
export * from './chat-menu.js';
export * from './limit-controls.js';
// Provider keys a host holds, set from Settings → Hosts (spec/02 § Provider keys).
export * from './provider-keys.js';
export * from './providerLimit.js';
export * from './tool-groups.js';
export * from './providers.js';
export * from './acpAgents.js';
export * from './modelEndpoints.js';
export * from './permissionModeCopy.js';
// Which permission modes each model can actually run in (spec/02 § Permission
// mode). Static, mirroring Claude Code's own denylist — see the module header.
export * from './modelCapabilities.js';
export * from './modelLabel.js';
export * from './accountDisplay.js';
export * from './folder-picker.js';
// Which of an account's rate-limit windows can actually stop work (spec/12) —
// one copy of the rule, because the host, the usage probe and every surface
// all render from it.
export * from './usageWindows.js';
export * from './availableModel.js';
export * from './accountState.js';
export * from './accountRowView.js';
// Claude on Amazon Bedrock: spend month and cap (spec/10 § Spending caps).
export * from './bedrock.js';
export * from './codec.js';
export * from './persisted-names.js';
export * from './openEnum.js';
export * from './compatContract.js';
export * from './host-health.js';
export * from './host-update-stuck.js';
export * from './compat-verdict.js';
export * from './host-update-status.js';
export * from './chat-status-label.js';
export * from './stop-warning.js';
export * from './chat-status.js';
export * from './artifact-ref.js';
export * from './chat-badge.js';
export * from './turn-failure.js';
export * from './running.js';
export * from './notification-display.js';
export * from './recovery-line.js';
export * from './line.js';
export * from './webhook-delivery.js';
export * from './permission-mode.js';
export * from './turn-states.js';
export * from './error-copy.js';
export * from './audio-errors.js';
export * from './toast-conditions.js';
export * from './codepoints.js';
export * from './cron-tz.js';
// The account's time zone, the one every agent-facing time is told in (spec/07 § Times).
export * from './account-timezone.js';
export * from './telemetry.js';
export * from './tv-bedtime.js';
export * from './spokenTime.js';
// The one natural-language renderer for a cron expression, shared by every
// surface that shows a schedule (spec/08 § Cron).
export * from './cron-describe.js';
export * from './job-describe.js';
// The one natural-language renderer for a recurrence trigger's RRULE, shared
// by every surface that shows one (spec/08 § Recurrence).
export * from './recurrence-describe.js';
export * from './background-task.js';
export * from './goals.js';
export * from './goal-editor.js';
// The Manager's Threads list — which chats it shows, needs-you first (spec/14
// § Manager view). Shared by the desktop strip and the phone's Chats tab.
export * from './snooze.js';
export * from './plural.js';
export * from './tool-runs.js';
export * from './tool-source.js';
export * from './chat-move.js';
export * from './chat-query.js';
export * from './chat-query-fields.js';
export * from './sweep-prompt.js';
export * from './manager-prompt.js';
export * from './manager-finished.js';
export * from './thread-rows.js';
export * from './manager-voice-prompt.js';
export * from './voice-instructions.js';
export * from './voice-relay.js';
export * from './link-summary-prompt.js';
export * from './voice-profiles.js';
export * from './question-expired-prompt.js';
export * from './meeting-prompts.js';
export * from './goal-prompt.js';
export * from './prompts/index.js';
export * from './watch-check-in-prompt.js';
export { WireDecodeError } from './errors.js';

/**
 * Canonical chatId constants for the special threads (spec/06). Surfaces and
 * server-side ingress (voice-device hook) reference these instead of
 * stringly-typed literals so a typo can't silently mis-route.
 *
 * The host owns the *full* registration list (including thread_manager) in
 * `packages/host/src/specialThreads.ts`; only the externally-addressable
 * threads need to be visible from server/surfaces.
 */
export const SPECIAL_THREAD_IDS = {
  manager: 'thread_manager',
} as const;
export type SpecialThreadIdValue = (typeof SPECIAL_THREAD_IDS)[keyof typeof SPECIAL_THREAD_IDS];

/**
 * The reserved special threads (the Manager). It is
 * bootstrapped by the host and are part of the install's fixed structure —
 * they cannot be deleted from a surface (spec/14 & spec/15: the "Delete chat"
 * action is hidden for special threads). The server enforces this regardless
 * of the UI hiding the affordance.
 */
export const RESERVED_SPECIAL_THREAD_IDS: ReadonlySet<string> = new Set([
  SPECIAL_THREAD_IDS.manager,
]);

/** True when `chatId` is a reserved special thread that must not be deleted. */
export function isReservedSpecialThread(chatId: string): boolean {
  return RESERVED_SPECIAL_THREAD_IDS.has(chatId);
}

/**
 * The basename the host gives each special thread's working folder — it lays
 * them out as `<patch home>/threads/<name>` (spec/06 § Where special threads
 * run). Kept beside `SPECIAL_THREAD_IDS` rather than derived from it because
 * the chatId (`thread_manager`) and the folder name (`manager`) are different
 * strings.
 */
// `speakers` is the folder of the retired Speakers thread; installs that had it
// still have the directory on disk and it must stay out of pickers.
const SPECIAL_THREAD_FOLDER_BASENAMES: ReadonlySet<string> = new Set(['manager', 'speakers']);

/**
 * True when `folder` IS a special thread's working directory, judged by path
 * alone (spec/06 § Where special threads run, spec/04 § Folders).
 *
 * Needed as well as the chatId test (`isReservedSpecialThread`) because a
 * folder reaching a picker through the server's folder roster or a host's
 * published registry arrives as a bare path with no chat attached — path is
 * then the only thing there is to test.
 *
 * Needed as well as the dot-directory test in `isJunkFolder` because the patch
 * home these sit under is relocatable (`PATCH_HOME`, spec/02 § Stack): on an
 * ordinary install they are `~/.patch/threads/*` and the dot rule catches them,
 * but a relocated home gives `/daemon-home/threads/manager`, which has no dot
 * segment at all and is still patch's own bookkeeping.
 *
 * The match is the LAST TWO segments — `threads/<manager|speakers>` (speakers: the retired thread's leftover folder) —
 * so a project of the user's own merely called `manager`, a directory called
 * `threads`, or something nested BELOW a thread dir is not one.
 */
export function isSpecialThreadFolder(folder: string): boolean {
  const segments = folder.split('/').filter((s) => s.length > 0);
  if (segments.length < 2) return false;
  return (
    segments[segments.length - 2] === 'threads' &&
    SPECIAL_THREAD_FOLDER_BASENAMES.has(segments[segments.length - 1] as string)
  );
}

/**
 * Recent-folder junk filter (spec/04 § Folders — "show only real user project
 * folders"). The recent/shortcut folder list is seeded from folders seen in
 * recent chats, which can include paths that are never user project roots —
 * throwaway scratch dirs and the host's own internal bookkeeping. Anything
 * matching this predicate is dropped from the picker's recent list, from every
 * dropdown built off that list, and from whatever those surfaces DEFAULT to: a
 * default is drawn from the same filtered set as the list it defaults within,
 * so nothing can be preselected that would not be offered.
 *
 * A folder is junk when it:
 *   - is a special thread's working dir by path (`isSpecialThreadFolder`) —
 *     the Manager, wherever the patch home happens to be;
 *   - has a dot-directory segment anywhere in its path (`.patch`, `.git`,
 *     `.cache`, …). On a default install this ALSO covers the thread dirs under
 *     `.patch/threads/*` — the source of the stray `/…/.patch/threads/manager`
 *     recent — but it stops covering them the moment `PATCH_HOME` moves, which
 *     is why the path test above is separate;
 *   - is a system scratch dir: `/tmp`, `/var/tmp`, `/private/tmp` (macOS), or
 *     `/var/folders/*` or `/private/var/folders/*` (macOS per-user temp).
 *
 * Explicit user-registered project roots are NOT run through this filter — they
 * are deliberate designations, not recents. Shared by the host registry and
 * the surface pickers so the rule is defined once. NO FALLBACK: this only
 * decides what the picker SHOWS; a stale/ad-hoc path still fails loudly on
 * spawn via the host's `folder exists` check.
 */
export function isJunkFolder(folder: string): boolean {
  if (!folder) return true;
  const segments = folder.split('/').filter((s) => s.length > 0);
  // Patch's own special-thread working dirs, wherever the patch home is.
  if (isSpecialThreadFolder(folder)) return true;
  // A dot-directory anywhere in the path.
  if (segments.some((s) => s.startsWith('.'))) return true;
  // System scratch roots.
  for (const root of ['/tmp', '/var/tmp', '/private/tmp']) {
    if (folder === root || folder.startsWith(`${root}/`)) return true;
  }
  // macOS reports its per-user temp dir by either name: /var is a link to /private/var.
  for (const root of ['/var/folders', '/private/var/folders']) {
    if (folder === root || folder.startsWith(`${root}/`)) return true;
  }
  return false;
}
/**
 * The display NAME of a folder — its basename (spec/14 § Sidebar, spec/15
 * § New chat flow: "Select a folder is too complex" → show the folder NAME, not
 * the whole absolute path). The full path stays available as muted secondary
 * text / a tooltip; this is only the primary label.
 *
 * Trailing slashes are ignored so `/home/tom/projects/portfolio/` and
 * `/home/tom/projects/portfolio` both read as `portfolio`. A root path (`/`) or
 * an empty string has no basename, so the original string is returned unchanged
 * rather than an empty label.
 */
export function folderName(folder: string): string {
  const segments = folder.split('/').filter((s) => s.length > 0);
  return segments.length > 0 ? (segments[segments.length - 1] as string) : folder;
}

/** A project is one folder on one host: the same path on two hosts is two projects. */
export function folderGroupKey(hostId: string, folder: string): string {
  return `${hostId}\u0000${folder}`;
}

/**
 * The project's name in a header: its basename, plus the host's name in
 * brackets when a project on another host shares that basename (spec/04 § Name
 * — the same rule a chat title follows). A name used on one host carries no host.
 */
export function projectLabel(
  folder: string,
  hostId: string,
  groups: ReadonlyArray<{ folder: string; hostId: string }>,
  hostNames: Record<string, string>,
): string {
  const base = folderName(folder);
  const ambiguous = groups.some((g) => g.hostId !== hostId && folderName(g.folder) === base);
  return ambiguous ? `${base} (${(hostNames[hostId] ?? hostId).trim()})` : base;
}

/**
 * Disambiguating display LABELS for a whole list of folders (spec/14 § Sidebar →
 * Recent folders, spec/15 § New chat flow: "recent should just show the folder
 * NAME, with extra path only when it's needed to tell two apart"). Each label is
 * the folder's basename (`folderName`) when that basename is unique in the list;
 * when several folders share a basename (e.g. two different `portfolio`
 * checkouts) those labels — and ONLY those — grow leftward by the fewest parent
 * segments that make the group distinct, prefixed with `…/` to mark that the
 * path was trimmed (omitted when the shown segments already are the whole path).
 * Order and length match the input, so callers can map labels back positionally.
 * This is the single shared rule so the same folder reads identically in every
 * picker; `folderName` stays the single-folder primitive it builds on.
 */
export function folderLabels(folders: string[]): string[] {
  const segsOf = (f: string): string[] => f.split('/').filter((s) => s.length > 0);
  // Group input positions by the basename everyone starts from.
  const groups = new Map<string, number[]>();
  folders.forEach((f, i) => {
    const name = folderName(f);
    const g = groups.get(name);
    if (g) g.push(i);
    else groups.set(name, [i]);
  });
  const labels = folders.map((f) => folderName(f));
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue; // unique basename — the plain name is enough
    const segs = idxs.map((i) => segsOf(folders[i] as string));
    const maxLen = Math.max(...segs.map((s) => s.length));
    // Grow the shown suffix until every member of this group is distinct (or we
    // run out of segments — identical paths simply share a label).
    let k = 2;
    for (; k < maxLen; k++) {
      const shown = segs.map((s) => s.slice(-k).join('/'));
      if (new Set(shown).size === segs.length) break;
    }
    idxs.forEach((i, j) => {
      const s = segs[j] as string[];
      const shown = s.slice(-k);
      const trimmed = shown.length < s.length;
      labels[i] = (trimmed ? '…/' : '') + shown.join('/');
    });
  }
  return labels;
}

// Jobs canonical types are exported via the subpath import `@patch/wire/jobs`
// to avoid bloating the default surface.
export * from './pairing.js';
export * from './ambiguous-titles.js';
export * from './snooze-format.js';
export * from './snooze-sheet.js';
export * from './client-crash.js';
export * from './action-text.js';
export * from './signin-context.js';
export * from './tts.js';
export * from './autoJobs.js';
export * from './history-ledger.js';
export * from './voice-app-allowed.js';
export * from './migration-status.js';

// Client view logic with no framework or platform in it.
export * from './quote-lines.js';
export * from './context-view.js';
export * from './job-groups.js';
export * from './job-sort.js';
export * from './job-token.js';
export * from './job-user-groups.js';
export * from './natural-cron.js';
export * from './prompts-page.js';
export * from './chat-summary.js';
export * from './pads.js';
