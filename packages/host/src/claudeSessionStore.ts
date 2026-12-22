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

import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { encodeFolder } from './history.js';

/** `~/.patch/chats/<chatId>/claude` — the chat's own `CLAUDE_CONFIG_DIR`. */
export function chatClaudeDir(chatDir: string): string {
  return join(chatDir, 'claude');
}

/** Where Claude Code keeps `sessionId`'s transcript inside the chat's own dir. */
export function chatTranscriptPath(chatDir: string, folder: string, sessionId: string): string {
  return join(chatClaudeDir(chatDir), 'projects', encodeFolder(folder), `${sessionId}.jsonl`);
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
