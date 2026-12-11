// toolsPrompt.ts: the built-in patch-tools guidance, and what a Settings save
// of it stores.

import { describe, it, expect } from 'vitest';
import { getPatchToolsPrompt, toolsPromptOverride } from '../src/toolsPrompt.js';

describe('getPatchToolsPrompt', () => {
  it("says what patch's tools are for, and nothing about any particular host", () => {
    const prompt = getPatchToolsPrompt();
    expect(prompt).toContain('# Patch tools');
    expect(prompt).toContain('patch_artifact');
    // Host facts (headless, no browser, localhost goes nowhere) are the
    // host's own instructions, which the user owns — not patch's.
    expect(prompt).not.toContain('localhost');
    expect(prompt).not.toContain('Headless');
  });
});

describe('restart guidance', () => {
  it('tells the agent background work dies when patch restarts its session', () => {
    expect(getPatchToolsPrompt()).toContain('every background process you started');
  });
});

describe('toolsPromptOverride: what a Settings save stores', () => {
  it('null restores the built-in default', () => {
    expect(toolsPromptOverride(null)).toBeUndefined();
  });

  it("saving the default's own text stores nothing, so later guidance still arrives", () => {
    expect(toolsPromptOverride(getPatchToolsPrompt())).toBeUndefined();
  });

  it('an edit is kept, and so is an empty field (guidance turned off)', () => {
    expect(toolsPromptOverride('# Mine')).toBe('# Mine');
    expect(toolsPromptOverride('')).toBe('');
  });
});

describe('subagent guidance', () => {
  it('points at patch_agent, not the native Agent/Task child or patch_delegate', async () => {
    const { getPatchToolsPrompt } = await import('../src/toolsPrompt.js');
    const p = getPatchToolsPrompt();
    expect(p).toContain('`patch_agent`');
    expect(p).not.toContain('use the `Agent`');
    expect(p).not.toContain('patch_delegate');
  });
});
