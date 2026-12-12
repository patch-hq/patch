import { PROMPT_CATALOGUE } from '@patch/wire';

/**
 * The built-in guidance patch appends to the agent's system prompt, telling it
 * what patch's own tools are for and when to reach for them.
 *
 * Shipped as a DEFAULT, not as a hidden directive: `principles.md § No hidden
 * prompt content` allows platform prompt content only where the user can see it
 * and edit it. This text is shown in Settings, editable there, and cleared by
 * emptying the field.
 *
 * It exists because patch's tools are deferred: the agent is told their names
 * and nothing else, so a tool it has never loaded loses every time to a
 * built-in that looks like it would do. `view_file` lost to `Read` that way —
 * `Read` renders an image collapsed into the agent's own context, so the user
 * never sees the picture, and nothing in the transcript says why.
 */
const PATCH_TOOLS_PROMPT_BASE = PROMPT_CATALOGUE.get('agent.tools-guidance').default;

/**
 * The patch-tools guidance: a DEFAULT the user can see and edit in Settings,
 * shown as `harnessToolsPromptDefault` and appended when no per-host override
 * is set. It says only what patch's own tools are for. Anything about a
 * particular host — "this box is headless, never hand out localhost URLs" —
 * belongs to that host's own agent instructions (its `~/.claude/CLAUDE.md`),
 * which the user owns, rather than being decided here by platform.
 */
export function getPatchToolsPrompt(): string {
  return PATCH_TOOLS_PROMPT_BASE;
}

/**
 * What a Settings save of the tools prompt stores: `null` restores the
 * built-in default, and so does saving the default's own text. Stored, that
 * text would be a frozen copy that never picks up a later change to the
 * built-in guidance — which is how one host's agents went two weeks without the
 * headless-host paragraph: its override was the guidance as it stood before
 * the paragraph was added. `''` is a real override (the guidance turned off).
 */
export function toolsPromptOverride(saved: string | null): string | undefined {
  return saved === null || saved === getPatchToolsPrompt() ? undefined : saved;
}

/**
 * Sentences of the default that are about Claude Code's own tools: ToolSearch
 * loading deferred tools, and a `Read` tool. Codex has neither (it reads
 * through its shell, and has its own `tool_search`), so they are left out of
 * what Codex is sent. A user's edited text that lacks them passes unchanged.
 */
const CLAUDE_ONLY_SENTENCES: ReadonlyArray<readonly [string, string]> = [
  [
    ' They are deferred: you are given their names but not their schemas, so\nload one with ToolSearch (`select:mcp__patch__<name>`) before calling it.',
    '',
  ],
  [
    ' — never `Read`. `Read` pulls the file into your own\n  context and shows the user a collapsed row, so they never see the picture.',
    '.',
  ],
];

/** The tools guidance as Codex is sent it: the Claude Code-only sentences removed. */
export function toolsPromptForCodex(prompt: string): string {
  return CLAUDE_ONLY_SENTENCES.reduce((text, [from, to]) => text.replace(from, to), prompt);
}
