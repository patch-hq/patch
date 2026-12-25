// toolsPrompt.ts: the built-in patch-tools guidance, as Codex gets it.

import { describe, it, expect } from 'vitest';
import { getPatchToolsPrompt, toolsPromptForCodex } from '../src/toolsPrompt.js';

describe('toolsPromptForCodex', () => {
  it('leaves out the Claude Code-only sentences and keeps the rest', () => {
    const codex = toolsPromptForCodex(getPatchToolsPrompt());
    expect(codex).not.toContain('ToolSearch');
    expect(codex).not.toContain('deferred');
    expect(codex).not.toContain('`Read`');
    expect(codex).toContain('use `view_file`.');
    expect(codex).toContain('`view_file` puts it on their screen');
    expect(codex).toContain('`patch_artifact`');
  });

  it("passes a user's own text through unchanged", () => {
    expect(toolsPromptForCodex('# Mine')).toBe('# Mine');
  });
});
