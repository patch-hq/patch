// The Claude trait's session-data hooks (spec/02 § Session history): sizes and clearing of what Claude Code keeps
// per session under the chat's config dir, with its settings and credentials left alone.

import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatClaudeDir } from '../src/claudeSessionStore.js';
import { HARNESS_TRAITS } from '../src/harnesses.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function chatDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'patch-session-data-'));
  dirs.push(dir);
  return dir;
}

function put(dir: string, rel: string, bytes: number): string {
  const path = join(dir, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, 'x'.repeat(bytes));
  return path;
}

describe('Claude session data', () => {
  const claude = HARNESS_TRAITS.claude;

  it('counts the transcript and session subdirs, and nothing else', async () => {
    const chat = chatDir();
    const claudeDir = chatClaudeDir(chat);
    put(claudeDir, 'projects/-work/s1.jsonl', 100);
    put(claudeDir, 'projects/-work/s1/tool-results/r.txt', 20);
    put(claudeDir, 'todos/t.json', 3);
    put(claudeDir, 'shell-snapshots/a.sh', 4);
    put(claudeDir, 'file-history/h/v1', 5);
    put(claudeDir, 'session-env/s1/e', 6);
    put(claudeDir, 'settings.json', 1000);
    put(claudeDir, '.credentials.json', 1000);
    expect(await claude.sessionDataBytes(chat)).toBe(138);
  });

  it('is 0 for a chat with no Claude dir, and for a dir with only some subdirs', async () => {
    const chat = chatDir();
    expect(await claude.sessionDataBytes(chat)).toBe(0);
    put(chatClaudeDir(chat), 'todos/t.json', 7);
    expect(await claude.sessionDataBytes(chat)).toBe(7);
  });

  it('clears the session subdirs, reports the bytes, and never touches settings or credentials', async () => {
    const chat = chatDir();
    const claudeDir = chatClaudeDir(chat);
    put(claudeDir, 'projects/-work/s1.jsonl', 100);
    put(claudeDir, 'todos/t.json', 3);
    const settings = put(claudeDir, 'settings.json', 50);
    const credentials = put(claudeDir, '.credentials.json', 60);
    const other = put(claudeDir, 'statsig/x', 9);

    expect(await claude.clearSessionData(chat)).toBe(103);

    expect(existsSync(join(claudeDir, 'projects'))).toBe(false);
    expect(existsSync(join(claudeDir, 'todos'))).toBe(false);
    expect(existsSync(settings)).toBe(true);
    expect(existsSync(credentials)).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(await claude.sessionDataBytes(chat)).toBe(0);
    // Nothing left to free is 0, not an error.
    expect(await claude.clearSessionData(chat)).toBe(0);
  });

  it('is nothing for providers that keep no per-chat data under the chat dir', async () => {
    const chat = chatDir();
    put(chatClaudeDir(chat), 'projects/-work/s1.jsonl', 100);
    for (const id of ['codex', 'acp'] as const) {
      expect(await HARNESS_TRAITS[id].sessionDataBytes(chat)).toBe(0);
      expect(await HARNESS_TRAITS[id].clearSessionData(chat)).toBe(0);
    }
    expect(existsSync(join(chatClaudeDir(chat), 'projects'))).toBe(true);
  });
});
