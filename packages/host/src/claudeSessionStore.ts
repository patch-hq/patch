// A chat's Claude conversation file (spec/04 § History).
//
// Each chat has ONE stable Claude config dir, `~/.patch/chats/<chatId>/claude`,
// which Claude Code reads and writes directly on every turn and every resume
// (`CLAUDE_CONFIG_DIR`). Its transcript is
// `<claudeDir>/projects/<encoded folder>/<sessionId>.jsonl` — the only live
// copy, with no throwaway `claude-resume-*` materialisation in between.
//
// This module is the host's side of that file, used BEFORE a turn spawns.
//
// Patch never edits the file (spec/04 § History): it does not rebuild,
// reseed, strip or annotate a session. What Claude Code wrote is what Claude
// Code resumes.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { copyUserConfigInto } from './claudeUserConfig.js';
import { encodeFolder } from './history.js';

/** `~/.patch/chats/<chatId>/claude` — the chat's own `CLAUDE_CONFIG_DIR`. */
export function chatClaudeDir(chatDir: string): string {
  return join(chatDir, 'claude');
}

/**
 * What Claude Code keeps per session inside its config dir: transcripts, and the todo lists, shell snapshots, file
 * history and environment captured with them. Its settings and credentials sit beside these and are never listed.
 */
export const CLAUDE_SESSION_SUBDIRS = [
  'projects',
  'todos',
  'shell-snapshots',
  'file-history',
  'session-env',
] as const;

/** Bytes under `path` (symlinks are counted as themselves, never followed); 0 when it does not exist. */
async function treeBytes(path: string): Promise<number> {
  let info;
  try {
    info = await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of await readdir(path)) total += await treeBytes(join(path, name));
  return total;
}

/** Bytes of session data Claude Code keeps for the chat. */
export async function claudeSessionDataBytes(chatDir: string): Promise<number> {
  const dir = chatClaudeDir(chatDir);
  let total = 0;
  for (const sub of CLAUDE_SESSION_SUBDIRS) total += await treeBytes(join(dir, sub));
  return total;
}

/** Removes the session data and returns the bytes freed. Settings and credentials files are left where they are. */
export async function clearClaudeSessionData(chatDir: string): Promise<number> {
  const dir = chatClaudeDir(chatDir);
  let freed = 0;
  for (const sub of CLAUDE_SESSION_SUBDIRS) {
    const path = join(dir, sub);
    const bytes = await treeBytes(path);
    await rm(path, { recursive: true, force: true, maxRetries: 3 });
    freed += bytes;
  }
  return freed;
}

/**
 * The config dir of a restricted process (spec/08 § Outside content). Claude Code loads settings, scripts
 * and memory from wherever it runs, so such a process has one of its own, which no other process is given.
 */
export const restrictedClaudeConfig = {
  /** Every restricted process's config dir of the chat is under it. */
  root: (chatDir: string): string => join(chatDir, 'claude-restricted'),
  dir: (chatDir: string, branchDir: string): string =>
    join(restrictedClaudeConfig.root(chatDir), branchDir),
  /** Nothing an earlier restricted process left is in it. Only the chat's transcripts are shared. */
  async make(chatDir: string, branchDir: string): Promise<void> {
    const dir = this.dir(chatDir, branchDir);
    const transcripts = join(chatClaudeDir(chatDir), 'projects');
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    mkdirSync(dir, { recursive: true });
    mkdirSync(transcripts, { recursive: true });
    symlinkSync(transcripts, join(dir, 'projects'));
    await copyUserConfigInto(dir);
  },
  /**
   * What of the chat's own dir the process may name. Beside the transcripts, only the tool results Claude
   * Code saves in `<folder>/<sessionId>`: every later process takes a transcript for what was really said.
   */
  reach: (chatDir: string): string[] => [
    restrictedClaudeConfig.root(chatDir),
    join(chatClaudeDir(chatDir), 'projects', '*', '*', 'tool-results'),
  ],
};

/** Where Claude Code, run under `configDir`, keeps `sessionId`'s transcript. */
export function transcriptPath(configDir: string, folder: string, sessionId: string): string {
  return join(configDir, 'projects', encodeFolder(folder), `${sessionId}.jsonl`);
}

/** Where it keeps it inside the chat's own dir. */
export function chatTranscriptPath(chatDir: string, folder: string, sessionId: string): string {
  return transcriptPath(chatClaudeDir(chatDir), folder, sessionId);
}

function nonEmpty(path: string): boolean {
  return existsSync(path) && statSync(path).size > 0;
}

/** The chat's transcript for `sessionId`, or null when it has none. */
export function findTranscript(opts: {
  chatDir: string;
  folder: string;
  sessionId: string;
}): string | null {
  const own = chatTranscriptPath(opts.chatDir, opts.folder, opts.sessionId);
  return nonEmpty(own) ? own : null;
}

export interface ClaudeSessionStoreOptions {
  folder: string;
  /** `~/.patch/chats/<chatId>`. */
  chatDir: string;
}

export interface SessionKey {
  projectKey?: string;
  sessionId: string;
}

export interface ClaudeSessionStore {
  /** The conversation `key` resumes from, as Claude Code wrote it, or null if none. */
  load(key: SessionKey): Promise<SessionStoreEntry[] | null>;
  /** Make the chat's own projects dir ready for Claude to resume in place. */
  prepare(): Promise<void>;
}

export function parseJsonl(text: string): SessionStoreEntry[] {
  const out: SessionStoreEntry[] = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    try {
      out.push(JSON.parse(line) as SessionStoreEntry);
    } catch {
      // A damaged line is skipped rather than failing the whole resume over it.
    }
  }
  return out;
}

export function createClaudeSessionStore(opts: ClaudeSessionStoreOptions): ClaudeSessionStore {
  return {
    async load(key) {
      const path = findTranscript({
        chatDir: opts.chatDir,
        folder: opts.folder,
        sessionId: key.sessionId,
      });
      if (path === null) return null;
      const entries = parseJsonl(await readFile(path, 'utf8'));
      if (entries.length === 0) return null;
      return entries;
    },

    async prepare() {
      await mkdir(join(chatClaudeDir(opts.chatDir), 'projects'), { recursive: true });
    },
  };
}

interface LinkedEntry extends SessionStoreEntry {
  uuid: string;
  parentUuid?: string | null;
  isSidechain?: boolean;
  isApiErrorMessage?: boolean;
  isMeta?: boolean;
}

/**
 * Where to reopen a conversation so that it no longer ends in messages refused unanswered: the last
 * message before them, or null when nothing came before. Undefined when it does not end in them:
 * whatever was really said after one stays. Undefined too when what came before is missing from the file, as
 * starting over would lose the rest of the conversation.
 */
export function pointBefore(
  entries: readonly SessionStoreEntry[],
  refused: readonly string[],
): string | null | undefined {
  const linked = entries.filter((e): e is LinkedEntry => typeof e['uuid'] === 'string');
  const byUuid = new Map(linked.map((e) => [e.uuid, e]));
  const above = (e: LinkedEntry) => byUuid.get(e.parentUuid ?? '');
  const isMessage = (e: LinkedEntry) =>
    (e.type === 'user' || e.type === 'assistant') && e.isApiErrorMessage !== true;

  let first: LinkedEntry | undefined;
  for (
    let at = linked.filter((e) => e.isSidechain !== true).at(-1);
    at !== undefined;
    at = above(at)
  ) {
    if (refused.includes(at.uuid)) first = at;
    else if (isMessage(at) && at.isMeta !== true) break;
  }
  if (first === undefined) return undefined;
  for (let at = first; ; ) {
    if (at.parentUuid == null) return null;
    const before = above(at);
    if (before === undefined || isMessage(before)) return before?.uuid;
    at = before;
  }
}

/**
 * Entries Claude wrote to `sessionId`'s transcript after `fromSize` bytes — the
 * way the host sees what never crossed the SDK stream (the `No response
 * requested.` Claude inserts on resuming an unanswered turn).
 */
export function entriesSince(path: string, fromSize: number): SessionStoreEntry[] {
  if (!existsSync(path)) return [];
  const buf = readFileSync(path);
  return parseJsonl(buf.subarray(Math.min(fromSize, buf.length)).toString('utf8'));
}

export function transcriptSize(path: string): number {
  return existsSync(path) ? statSync(path).size : 0;
}
