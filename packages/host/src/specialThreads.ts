// Special thread — the Manager (group 11, spec/06).
//
// On host boot we ensure the thread folder exists (with an
// *empty* CLAUDE.md the user owns and fills in) and that the chat_state map
// contains the reserved entry `thread_manager`.
//
// Per spec/06: patch creates the folders + an *empty* CLAUDE.md and never
// overwrites it. We do the empty-file create via {flag: 'wx'} so a re-run
// never clobbers user edits.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Logger } from 'pino';
import type { ChatInputSource, SpeakerStamp } from '@patch/wire';
import { ChatStateMap } from './chatState.js';
import type { SdkPermissionMode } from './chatState.js';
import type { MetaStore, NewChatMeta } from './meta.js';

/**
 * Who spoke, inside a voice turn's tag, so the agent knows. Empty on a person's own device. A name
 * cannot close the tag: its brackets are dropped.
 */
export function speakerTag(speaker: SpeakerStamp | undefined): string {
  if (speaker === undefined) return '';
  const who = speaker.name?.replace(/[[\]•\n]/g, '') ?? 'not identified';
  const how = speaker.by === 'trusted-device' ? 'trusted device' : speaker.role;
  return ` • speaker: ${who}, ${how}`;
}

/**
 * Derive the per-turn `voicePrefix` tag for an inbound `chat.input` that
 * carries ingress `source` metadata .
 *
 * Physical voice-device turns are tagged `[voice • device:<deviceId>]` so the
 * agent knows which device it's hearing from (kitchen, bedroom, …)
 * and can shape its reply.
 *
 * A `voice-app` source on a `chat.input` is the mobile voice-NOTE upload path
 * (spec/07 § End-to-end voice transport): the server injects the transcript as
 * a `chat.input` carrying `{ kind: 'voice-app', surfaceKind }`, and it must land
 * tagged `[voice • <surfaceKind>]` exactly as a streamed note would. (The
 * streaming audio-WSS path tags its turn at the session boundary in
 * `submitUserTurn` and never routes through here, so there's no double-tag.)
 *
 * Other sources are plain text — not tagged. Returns `undefined` when no tag
 * applies.
 */
export function voicePrefixForSource(source: ChatInputSource | undefined): string | undefined {
  if (source?.kind === 'voice-device') {
    return `[voice • device:${source.deviceId}${speakerTag(source.speaker)}] `;
  }
  if (source?.kind === 'voice-app') {
    return `[voice • ${source.surfaceKind}${speakerTag(source.speaker)}] `;
  }
  return undefined;
}

export const SPECIAL_THREAD_IDS = ['thread_manager'] as const;
export type SpecialThreadId = (typeof SPECIAL_THREAD_IDS)[number];

export function isSpecialThreadId(chatId: string): chatId is SpecialThreadId {
  return (SPECIAL_THREAD_IDS as readonly string[]).includes(chatId);
}

export const SPECIAL_THREAD_FOLDER_NAMES: Record<SpecialThreadId, string> = {
  thread_manager: 'manager',
};

/**
 * Where a special thread's working folder is: `~/.patch/threads/<name>` on the
 * host the server has running the Manager (spec/02 § Stack, spec/06 § Where special threads run).
 *
 * Resolved from the host's own patch home — i.e. from the host user's HOME —
 * and from nothing else. It used to be resolved from `process.cwd()`, which is
 * the same directory only when somebody happens to start the host from their
 * home directory: under a service manager the working directory is `/`, and the
 * host died at boot trying to create `/.patch/threads/manager`. The service
 * unit deliberately carries no working directory (spec/02 § Runtime and
 * installation), so this must not depend on one.
 */
export function specialThreadFolder(patchHome: string, id: SpecialThreadId): string {
  return resolve(patchHome, 'threads', SPECIAL_THREAD_FOLDER_NAMES[id]);
}

export interface EnsureSpecialThreadsOptions {
  /** The host's `~/.patch`, resolved from the host user's HOME. */
  patchHome: string;
  metaStore: MetaStore;
  chatState: ChatStateMap;
  now: () => number;
  logger: Logger;
  /**
   * The mode a special thread is stamped with when it is first bootstrapped
   * (spec/02 § Permission mode) — the host default in force at that moment,
   * exactly like any other chat created now.
   */
  permissionModeDefault: SdkPermissionMode;
}

/**
 * Idempotent bootstrap of one special thread: its folder and empty CLAUDE.md (only if missing) and its
 * chat_state + meta entries (only if missing). It runs in `folder`, or in its own folder under patch home.
 */
export function ensureSpecialThread(
  opts: EnsureSpecialThreadsOptions,
  id: SpecialThreadId,
  folder?: string,
): void {
  const { patchHome, metaStore, chatState, now, logger, permissionModeDefault } = opts;
  const ts = now();
  if (folder === undefined) {
    folder = specialThreadFolder(patchHome, id);
    mkdirSync(folder, { recursive: true });
    const claudeMd = join(folder, 'CLAUDE.md');
    if (!existsSync(claudeMd)) {
      // Empty file per spec/06 ## Where special threads run.
      writeFileSync(claudeMd, '', { encoding: 'utf8', mode: 0o644 });
      logger.info({ threadId: id, claudeMd }, 'special-thread CLAUDE.md created (empty)');
    }
  }
  if (!chatState.has(id)) {
    const existing = metaStore.read(id);
    const meta: NewChatMeta = existing ?? {
      chatId: id,
      folder,
      name: SPECIAL_THREAD_FOLDER_NAMES[id],
      nextSeq: 0,
      pinned: id === 'thread_manager',
      pinnedAt: id === 'thread_manager' ? ts : null,
      status: 'active',
      archivedAt: null,
      permissionMode: permissionModeDefault,
      createdAt: ts,
      updatedAt: ts,
    };
    if (!existing) metaStore.write(meta);
    chatState.set({
      chatId: id,
      name: meta.name,
      preview: meta.preview ?? null,
      goalSet: meta.goalSet ?? null,
      reminder: meta.reminder ?? null,
      reminderEvery: null,
      reminderTurnsSince: 0,
      reminderLastAt: ts,
      declaredStatus: null,
      statusSummary: null,
      statusKind: null,
      turnSummary: null,
      todos: [],
      decisions: [],
      lastFiredTodo: null,
      todosEditedBy: null,
      hiddenNotice: null,
      skillsRun: new Set(),
      goalNotice: null,
      pendingHookAdvice: [],
      consecutiveHookBlocks: 0,
      pendingAgentResponseCheckId: null,
      turnWasHookResubmit: false,
      folder: meta.folder,
      activity: 'idle',
      // Never read for these — special threads are skipped by the
      // chat-completion notifier outright (spec/09 § Chat completion).
      turnOrigin: 'user',
      lastMessages: [],
      lastUpdated: meta.updatedAt,
      lastActivityAt: meta.updatedAt,
      sessionId: meta.sessionId,
      model: undefined,
      effort: meta.effort,
      // A special thread carries its own mode like every other chat. An
      // existing one keeps what it was stamped with; a brand-new one takes
      // the host default now and keeps it (spec/02 § Permission mode).
      permissionMode: meta.permissionMode ?? permissionModeDefault,
      disabledTools: meta.disabledTools,
      nextSeq: meta.nextSeq,
      pinned: meta.pinned ?? id === 'thread_manager',
      pinnedAt: meta.pinnedAt ?? (id === 'thread_manager' ? ts : null),
      disabled: meta.disabled ?? false,
      status: meta.status ?? 'active',
      archivedAt: meta.archivedAt ?? null,
      // Special threads occupy fixed sidebar slots and are never snoozed.
      snoozedUntil: null,
      snoozeRecords: [],
      // ...nor hidden (spec/04 § Hidden).
      hidden: false,
      hiddenAt: 0,
      createdAt: meta.createdAt,
      lastUserActivity: meta.lastUserActivity ?? meta.createdAt,
      lastError: null,
    });
    logger.info({ threadId: id, folder }, 'special-thread bootstrapped');
  }
}
