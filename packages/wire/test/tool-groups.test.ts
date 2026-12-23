import { describe, expect, it } from 'vitest';
import {
  McpServerConfig,
  mcpServerSummary,
  claudeMcpScope,
  claudeMcpState,
  mcpNeedsSignIn,
  mcpToolsAcrossHosts,
  mcpServerProblem,
  voiceToolCount,
  toolGroupOf,
  TOOL_GROUPS,
  SCREEN_TOOL_GROUPS,
  groupsInUse,
  offeredToolGroups,
  agentDisabledToolIds,
  agentToolGroupOf,
  withVoiceToolSwitch,
  type McpServerTools,
} from '../src/index.js';

const server = McpServerConfig.parse({
  name: 'home',
  url: 'http://ha.local/api/mcp',
  enabled: true,
  voice: true,
});
const read: McpServerTools = {
  tools: [
    { name: 'GetState', description: '' },
    { name: 'TurnOff', description: '' },
    { name: 'TurnOn', description: '' },
  ],
};

describe('MCP server config', () => {
  it('every tool is on for the voice until switched off', () => {
    expect(server).toMatchObject({ voice: true, voiceOff: [] });
  });
  it('a server saved without a Voice choice is refused', () => {
    expect(
      McpServerConfig.safeParse({ name: 'x', url: 'http://h/mcp', enabled: true }).success,
    ).toBe(false);
  });
  it('is a command or a URL, not both', () => {
    expect(
      McpServerConfig.safeParse({
        name: 'x',
        command: 'a',
        args: [],
        env: {},
        enabled: true,
        voice: true,
      }).success,
    ).toBe(true);
    expect(
      McpServerConfig.safeParse({
        name: 'x',
        command: 'a',
        args: [],
        env: {},
        url: 'http://h/mcp',
        enabled: true,
        voice: true,
      }).success,
    ).toBe(false);
  });
});

describe('voice tool switches', () => {
  it('stores only the turned-off names; a new tool is simply on', () => {
    const off = withVoiceToolSwitch(server, 'TurnOff', false);
    expect(off.voiceOff).toEqual(['TurnOff']);
    expect(mcpServerSummary(off, read)).toBe('3 tools · 1 turned off for the voice');
    expect(withVoiceToolSwitch(off, 'TurnOff', true).voiceOff).toEqual([]);
    const grown: McpServerTools = {
      tools: [...read.tools, { name: 'Brightness', description: '' }],
    };
    expect(mcpServerSummary(off, grown)).toBe('4 tools · 1 turned off for the voice');
  });
  it('says why a server has no tools', () => {
    expect(mcpServerSummary({ ...server, voice: false }, read)).toBe('Voice off');
    expect(mcpServerSummary(server, { failure: { error: 'Refused', hosts: ['a'] } })).toBe('');
  });
  it('counts what the voice has', () => {
    const base = voiceToolCount([], [], {});
    expect(voiceToolCount([server], [], { home: read })).toBe(base + 3);
    expect(voiceToolCount([{ ...server, voiceOff: ['TurnOff'] }], [], { home: read })).toBe(
      base + 2,
    );
    expect(voiceToolCount([], ['chats'], {})).toBe(base - 5);
  });
  it('groups the built-in tools', () => {
    expect(toolGroupOf('set_timer')).toBe('timers');
    expect(toolGroupOf('update_timer')).toBe('timers');
    expect(toolGroupOf('end_call')).toBeUndefined();
  });
});

describe('agent tool groups', () => {
  it('an off group disables its Patch MCP tools by their gating ids, and nothing else', () => {
    expect(agentDisabledToolIds([])).toEqual([]);
    const off = agentDisabledToolIds(['timers']);
    expect(off).toContain('mcp__patch__patch_wake_me');
    expect(off).not.toContain('mcp__patch__patch_send_to');
    expect(agentToolGroupOf('mcp__patch__patch_send_to')).toBe('chats');
    expect(agentToolGroupOf('mcp__patch__patch_spawn')).toBeUndefined();
  });
  it('no tool is in two groups, on either side', () => {
    const agent = TOOL_GROUPS.flatMap((g) => g.agentTools);
    const voice = TOOL_GROUPS.flatMap((g) => g.tools);
    expect(new Set(agent).size).toBe(agent.length);
    expect(new Set(voice).size).toBe(voice.length);
  });
  it('every group has Patch tools for agents, so every group has an Agent switch', () => {
    expect(TOOL_GROUPS.filter((g) => g.agentTools.length === 0)).toEqual([]);
  });
});

describe('the Timers Agent switch covers the agent timer tools', () => {
  it('turning it off disables set, update, cancel and list', () => {
    const off = agentDisabledToolIds(['timers']);
    for (const t of ['set', 'update', 'cancel', 'list'])
      expect(off).toContain(`mcp__patch__patch_${t}_timer${t === 'list' ? 's' : ''}`);
  });
});

describe('the Screens group', () => {
  it('has a Voice and an Agent switch over the screen and card tools', () => {
    const g = TOOL_GROUPS.find((x) => x.id === 'screens')!;
    expect(g.tools).toEqual([
      'list_screens',
      'show_on_screen',
      'update_screen',
      'remove_from_screen',
      'show_card',
      'list_cards',
      'dismiss_card',
    ]);
    expect(toolGroupOf('show_card')).toBe('screens');
    expect(agentToolGroupOf('mcp__patch__patch_show_card')).toBe('screens');
    expect(toolGroupOf('show_on_screen')).toBe('screens');
    expect(agentToolGroupOf('mcp__patch__patch_show_on_screen')).toBe('screens');
  });
  it('turning the Agent switch off disables the screen and card tools', () => {
    expect(agentDisabledToolIds(['screens']).sort()).toEqual([
      'mcp__patch__patch_dismiss_card',
      'mcp__patch__patch_list_cards',
      'mcp__patch__patch_list_screens',
      'mcp__patch__patch_remove_from_screen',
      'mcp__patch__patch_show_card',
      'mcp__patch__patch_show_on_screen',
      'mcp__patch__patch_update_screen',
    ]);
  });
});

describe('mcpToolsAcrossHosts', () => {
  const ok = { tools: [{ name: 'click', description: 'Click' }] };
  it('takes the tools from the first host that got them, and names the hosts that could not when another could', () => {
    const readings = mcpToolsAcrossHosts([
      { label: 'a', mcpTools: { x: { error: 'no npx' } } },
      { label: 'b', mcpTools: { x: ok } },
      { label: 'c', mcpTools: { x: { error: 'no npx' } } },
      { label: 'd' },
    ]);
    expect(readings['x']).toEqual({
      tools: ok.tools,
      failure: { error: 'no npx', hosts: ['a', 'c'] },
    });
    expect(mcpServerProblem(readings['x'])).toBe('no npx (on a, c)');
  });

  it('leaves a host that is not named out of the hosts it lists', () => {
    const readings = mcpToolsAcrossHosts([
      { label: null, mcpTools: { x: { error: 'no npx' } } },
      { label: 'b', mcpTools: { x: ok } },
    ]);
    expect(mcpServerProblem(readings['x'])).toBe('no npx');
    expect(
      mcpServerProblem(
        mcpToolsAcrossHosts([{ label: null, mcpTools: { x: { error: 'e' } } }])['x'],
      ),
    ).toBe('e');
  });

  it('says the problem plainly when no host got the tools, and has none when all did', () => {
    const failed = mcpToolsAcrossHosts([{ label: 'a', mcpTools: { x: { error: 'e' } } }]);
    expect(mcpServerProblem(failed['x'])).toBe('e');
    expect(
      mcpServerProblem(mcpToolsAcrossHosts([{ label: 'a', mcpTools: { x: ok } }])['x']),
    ).toBeNull();
  });
});

describe('Screens and TV groups follow the experiment', () => {
  it('are left out of what is offered, and counted out, while it is off', () => {
    expect(offeredToolGroups(false).map((g) => g.id)).not.toContain('screens');
    expect(offeredToolGroups(true).map((g) => g.id)).toContain('tv');
    const on = voiceToolCount([], groupsInUse([], true), {});
    const off = voiceToolCount([], groupsInUse([], false), {});
    const hidden = TOOL_GROUPS.filter((g) => SCREEN_TOOL_GROUPS.includes(g.id)).reduce(
      (n, g) => n + g.tools.length,
      0,
    );
    expect(on - off).toBe(hidden);
  });
});

describe('Claude Code server rows', () => {
  const refused = mcpToolsAcrossHosts([{ label: 'a', mcpTools: { x: { needsAuth: true } } }])['x'];
  const ok = mcpToolsAcrossHosts([
    { label: 'a', mcpTools: { x: { tools: [{ name: 't', description: '' }] } } },
  ])['x'];

  it('needs sign-in only while refused and holding no credential', () => {
    expect(mcpNeedsSignIn(refused, false)).toBe(true);
    expect(mcpNeedsSignIn(refused, true)).toBe(false);
    expect(mcpNeedsSignIn(ok, false)).toBe(false);
    expect(mcpNeedsSignIn(undefined, false)).toBe(false);
  });

  it('states why a server is unusable before anything else', () => {
    expect(claudeMcpState({ problem: 'sends custom headers', on: true }, ok, true)).toEqual({
      text: 'sends custom headers',
      error: true,
    });
    expect(claudeMcpState({ on: true }, refused, false)).toEqual({
      text: 'Needs sign-in',
      error: false,
    });
    expect(claudeMcpState({ on: true }, ok, false)).toEqual({ text: '1 tool', error: false });
    expect(claudeMcpState({ on: true }, undefined, false).text).toBe('Reading tools…');
    expect(claudeMcpState({ on: false }, undefined, false).text).toBe('Off');
    expect(
      claudeMcpState(
        { on: true },
        mcpToolsAcrossHosts([{ label: 'a', mcpTools: { x: { error: 'no npx' } } }])['x'],
        false,
      ),
    ).toEqual({ text: 'no npx', error: true });
  });

  it('names the scope by the project folder', () => {
    expect(claudeMcpScope({ file: 'claude' })).toBe('User');
    expect(claudeMcpScope({ file: 'project', folder: '/work/app/' })).toBe('Project app');
  });
});
