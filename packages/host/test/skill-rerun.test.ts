import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPrompt, type PromptHost } from '../src/chat/prompt.js';
import type { ChatState } from '../src/chatState.js';

const host = {
  folderTrust: { isTrusted: () => true },
  now: () => 0,
  rewrite: () => undefined,
  consumeSendBacks: () => '',
  consumeVoice: () => '',
  consumeDocumentDiffs: () => '',
} as unknown as PromptHost;

function setup() {
  const folder = mkdtempSync(join(tmpdir(), 'rerun-'));
  const dir = join(folder, '.claude', 'skills', 'demo');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  writeFileSync(file, '---\ndescription: d\n---\nversion one');
  const state = {
    chatId: 'c',
    folder,
    skillsRun: new Set<string>(),
    todosEditedBySurface: false,
    hiddenNotice: null,
    goalNotice: null,
    goal: null,
    reminder: null,
  } as unknown as ChatState;
  return { state, file };
}

describe('skill re-run', () => {
  it('leaves the first run to Claude Code and resends the current file on the second', () => {
    const { state, file } = setup();
    const first = buildPrompt(host, state, { chatId: 'c', message: '/demo' });
    expect(first).toBe('/demo');
    writeFileSync(file, '---\ndescription: d\n---\nversion two');
    const second = buildPrompt(host, state, { chatId: 'c', message: '/demo go' });
    expect(second.startsWith('/demo ')).toBe(true);
    expect(second).toContain('version two');
    expect(second).toContain('go');
  });

  it('ignores plain text and unknown commands', () => {
    const { state } = setup();
    expect(buildPrompt(host, state, { chatId: 'c', message: 'hi' })).toBe('hi');
    buildPrompt(host, state, { chatId: 'c', message: '/nope' });
    expect(buildPrompt(host, state, { chatId: 'c', message: '/nope' })).toBe('/nope');
  });
});
