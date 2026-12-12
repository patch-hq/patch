// Fixture payloads for the context capture tests: a Claude Code `init` message, a
// `getContextUsage()` response and a memory sink, shaped like the real ones in the SDK types.

import { createHash } from 'node:crypto';
import type { CaptureInputs, ContextUsage, Sink } from '../../src/context/manifest.js';
import { parseInit } from '../../src/context/manifest.js';
import { HARNESS_TRAITS } from '../../src/harnesses.js';

export const INIT_MESSAGE = {
  type: 'system',
  subtype: 'init',
  claude_code_version: '2.1.346',
  model: 'claude-opus-5-5',
  cwd: '/work/app',
  permissionMode: 'default',
  apiKeySource: 'none',
  tools: ['Read', 'Edit', 'Bash', 'ToolSearch', 'mcp__patch__patch_notify', 'mcp__docs__search'],
  mcp_servers: [
    { name: 'patch', status: 'connected' },
    { name: 'docs', status: 'connected' },
    { name: 'figma', status: 'pending' },
  ],
  slash_commands: ['review', 'deploy'],
  skills: ['deploy', 'plugin-skill'],
  plugins: [{ name: 'reviewer', path: '/home/u/.claude/plugins/reviewer' }],
  output_style: 'default',
  uuid: 'u1',
  session_id: 's1',
};

export const CONTEXT_USAGE: ContextUsage = {
  memoryFiles: [{ path: '/work/app/CLAUDE.md', type: 'Project', tokens: 321 }],
  mcpTools: [
    { name: 'search', serverName: 'docs', tokens: 120, isLoaded: true },
    { name: 'fetch', serverName: 'docs', tokens: 80, isLoaded: false },
  ],
  systemPromptSections: [{ name: 'Tone and style', tokens: 410 }],
  skills: { skillFrontmatter: [{ name: 'plugin-skill', source: 'plugin', tokens: 33 }] },
};

/** A sink that keeps text in memory and counts the writes. */
export function memorySink(): { sink: Sink; texts: Map<string, string> } {
  const texts = new Map<string, string>();
  return {
    texts,
    sink: (text) => {
      const hash = createHash('sha256').update(text).digest('hex');
      texts.set(hash, text);
      return { hash, bytes: Buffer.byteLength(text, 'utf8') };
    },
  };
}

export function inputs(over: Partial<CaptureInputs> = {}): CaptureInputs {
  const init = parseInit(INIT_MESSAGE);
  const provider = over.provider ?? 'claude';
  return {
    provider,
    traits: HARNESS_TRAITS[provider].context,
    cwd: '/work/app',
    pieces: [],
    systemPrompt: undefined,
    toolEdits: {},
    nativeRemovals: ['Agent', 'Task'],
    mcpServers: [
      { name: 'patch', owner: 'patch', transport: 'stdio', where: 'node mcp.js' },
      { name: 'docs', owner: 'third_party', transport: 'http', where: 'https://docs.example/mcp' },
    ],
    patchMcpOff: false,
    skillCatalogue: undefined,
    files: [],
    failures: [],
    mcpInstructions: {},
    init,
    usage: undefined,
    ...over,
  };
}
