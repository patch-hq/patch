// The MCP servers' tools on a voice call (spec/07 § Voice tools), against a real
// MCP server and the real SDK client joined by an in-memory transport.
import { SpeakerGate } from '../src/audio/deviceVoice.js';
import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { McpServerConfig, ToolGroup } from '@patch/wire';
import { VoiceToolbox } from '../src/audio/voiceTools.js';
import { VoiceAgentCall } from '../src/audio/voiceAgentCall.js';
import type { VoiceAgentLink } from '../src/audio/voiceAgent.js';

const logger = pino({ level: 'silent' });

function homeServer(): McpServer {
  const s = new McpServer({ name: 'home', version: '1.0.0' });
  s.tool('GetState', 'Read an entity', { entity: z.string() }, async ({ entity }) => ({
    content: [{ type: 'text', text: `${entity} is on` }],
  }));
  s.tool('TurnOff', 'Turn something off', { entity: z.string() }, async () => ({
    content: [{ type: 'text', text: 'done' }],
  }));
  return s;
}

function config(over: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    name: 'home',
    url: 'http://ha.local/api/mcp',
    enabled: true,
    voice: true,
    voiceOff: [],
    ...over,
  } as McpServerConfig;
}

function setup(initial: McpServerConfig[], groupsOff: ToolGroup[] = []) {
  const state = { servers: initial, groupsOff, server: homeServer() };
  const toolbox = new VoiceToolbox({
    logger,
    servers: () => state.servers,
    groupsOff: () => state.groupsOff,
    connect: async (_spec, changed) => {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await state.server.connect(b);
      const client = new Client({ name: 't', version: '1' });
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => changed());
      await client.connect(a);
      return client;
    },
  });
  return { state, toolbox };
}

describe('VoiceToolbox', () => {
  it("lists a server's tools with their schemas, namespaced by server", async () => {
    const { toolbox } = setup([config()]);
    const set = await toolbox.open();
    expect(set.problems).toEqual([]);
    expect(set.specs.map((t) => t.name)).toEqual(['home__GetState', 'home__TurnOff']);
    expect(set.specs[0]!.schema).toMatchObject({
      type: 'object',
      properties: { entity: { type: 'string' } },
    });
    expect(set.resolve('home__GetState')).toEqual({ server: 'home', tool: 'GetState' });
  });

  it('hides tools turned off for the voice, and servers whose voice switch is off', async () => {
    const { toolbox, state } = setup([config({ voiceOff: ['TurnOff'] })]);
    expect((await toolbox.open()).specs.map((t) => t.name)).toEqual(['home__GetState']);
    state.servers = [config({ voice: false })];
    expect((await toolbox.open()).specs).toEqual([]);
  });

  it('a tool the server adds later is on, with nothing ticked', async () => {
    const { toolbox, state } = setup([config({ voiceOff: ['TurnOff'] })]);
    expect((await toolbox.open()).specs).toHaveLength(1);
    state.server.tool('Brightness', 'Set brightness', { level: z.number() }, async () => ({
      content: [{ type: 'text', text: 'ok' }],
    }));
    expect((await toolbox.open()).specs.map((t) => t.name)).toContain('home__Brightness');
  });

  it('refuses a tool that was turned off or removed since the call began', async () => {
    const { toolbox, state } = setup([config()]);
    await toolbox.open();
    state.servers = [config({ voiceOff: ['TurnOff'] })];
    await expect(toolbox.call('home', 'TurnOff', {})).rejects.toThrow(/turned off/);
    await expect(toolbox.call('home', 'Gone', {})).rejects.toThrow(/no longer has a tool/);
  });

  it('reports an unreachable server and leaves its tools out, telling Settings why', async () => {
    const onListed = vi.fn();
    const toolbox = new VoiceToolbox({
      logger,
      servers: () => [config()],
      groupsOff: () => [],
      onListed,
      connect: async () => {
        throw new Error('connection refused');
      },
    });
    const set = await toolbox.open();
    expect(set.specs).toEqual([]);
    expect(set.problems[0]).toMatch(/home tools are not available.*connection refused/);
    expect(onListed).toHaveBeenCalledWith({ home: { error: "Can't connect to it" } });
  });

  it('starts a call without a server that has not answered, and announces its tools when it does', async () => {
    const { state } = setup([config()]);
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((r) => (answer = r));
    const toolbox = new VoiceToolbox({
      logger,
      servers: () => state.servers,
      groupsOff: () => [],
      startWaitMs: 20,
      connect: async () => {
        await answered;
        const [a, b] = InMemoryTransport.createLinkedPair();
        await state.server.connect(b);
        const client = new Client({ name: 't', version: '1' });
        await client.connect(a);
        return client;
      },
    });
    const changed = vi.fn();
    toolbox.onToolsChanged(changed);
    const set = await toolbox.open();
    expect(set.specs).toEqual([]);
    expect(set.problems[0]).toMatch(/home has not answered yet/);
    answer();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith('home'));
    const later = await toolbox.open();
    expect(later.specs.map((t) => t.name)).toContain('home__GetState');
    expect(later.problems).toEqual([]);
  });
});

const link = (): VoiceAgentLink => {
  const recorded: Array<{ tool: string; outcome?: unknown }> = [];
  return {
    waitingApprovals: () => [],
    recordToolCall: (_chat: string, req: { server: string; tool: string }) => {
      const r: { tool: string; outcome?: unknown } = { tool: `mcp__${req.server}__${req.tool}` };
      recorded.push(r);
      return (outcome: unknown) => {
        r.outcome = outcome;
      };
    },
    recorded,
  } as unknown as VoiceAgentLink;
};

describe('a call through MCP', () => {
  it('declares the MCP tools beside the built-ins and returns the result into the call', async () => {
    const { toolbox } = setup([config({ voiceOff: ['TurnOff'] })], ['timers']);
    const l = link();
    const call = new VoiceAgentCall({
      gate: SpeakerGate.unwired('web', 'surface-1'),
      link: l,
      toolbox,
      sessionId: 's',
      chatId: 'c',
      source: { kind: 'voice-app', surfaceKind: 'web', sessionId: 's' },
      logger,
      sendAudio: () => undefined,
    });
    await call.loadTools();
    const names = call
      .tools({ provider: 'elevenlabs', handoff: 'auto', lookBack: true, switchChat: true })
      .map((t) => t.name);
    expect(names).toContain('pass_to_agent');
    expect(names).toContain('home__GetState');
    expect(names).not.toContain('home__TurnOff');
    expect(call.handles('home__GetState')).toBe(true);
    expect(await call.runTool('home__GetState', { entity: 'light.hall' })).toBe('light.hall is on');
    expect((l as unknown as { recorded: unknown[] }).recorded).toEqual([
      { tool: 'mcp__home__GetState', outcome: { result: 'light.hall is on', isError: false } },
    ]);
  });

  it("turns a group of Patch's own tools off for the voice", async () => {
    const { toolbox } = setup([], ['chats']);
    const call = new VoiceAgentCall({
      gate: SpeakerGate.unwired('web', 'surface-1'),
      link: link(),
      toolbox,
      sessionId: 's',
      chatId: 'c',
      source: { kind: 'voice-app', surfaceKind: 'web', sessionId: 's' },
      logger,
      sendAudio: () => undefined,
    });
    await call.loadTools();
    const names = call
      .tools({ provider: 'elevenlabs', handoff: 'auto', lookBack: true, switchChat: true })
      .map((t) => t.name);
    expect(names).not.toContain('find_chats');
    expect(names).not.toContain('send_to_chat');
    expect(names).toContain('end_call');
  });
});

describe('a tool a provider cannot take', () => {
  it('is left out of the call, logged and shown on the call bar, and the call carries on', async () => {
    const { toolbox, state } = setup([config()]);
    state.server.tool(
      'SetAttrs',
      'Set free-form attributes',
      { attrs: z.record(z.string()) },
      async () => ({
        content: [{ type: 'text', text: 'ok' }],
      }),
    );
    const errors: string[] = [];
    const call = new VoiceAgentCall({
      gate: SpeakerGate.unwired('web', 'surface-1'),
      link: link(),
      toolbox,
      sessionId: 's',
      chatId: 'c',
      source: { kind: 'voice-app', surfaceKind: 'web', sessionId: 's' },
      logger,
      sendAudio: (e) => {
        if (e.type === 'audio.error') errors.push(e.message);
      },
    });
    await call.loadTools();
    const opts = { handoff: 'auto', lookBack: true, switchChat: true } as const;
    const names = call.tools({ provider: 'elevenlabs', ...opts }).map((t) => t.name);
    expect(names).toContain('home__GetState');
    expect(names).not.toContain('home__SetAttrs');
    expect(errors).toEqual(['home: 1 tool left out on ElevenLabs: SetAttrs']);
    // OpenAI takes free-form objects, so there it stays.
    expect(call.tools({ provider: 'openai', ...opts }).map((t) => t.name)).toContain(
      'home__SetAttrs',
    );
    expect(errors).toHaveLength(1);
  });
});

describe('a server changing its tools during a call', () => {
  function open(reload: () => string | null) {
    const { state, toolbox } = setup([config()]);
    const errors: string[] = [];
    const call = new VoiceAgentCall({
      gate: SpeakerGate.unwired('web', 'surface-1'),
      link: link(),
      toolbox,
      sessionId: 's',
      chatId: 'c',
      source: { kind: 'voice-app', surfaceKind: 'web', sessionId: 's' },
      logger,
      sendAudio: (e) => {
        if (e.type === 'audio.error') errors.push(e.message);
      },
    });
    return { state, call, errors, reload: reload };
  }
  const names = (call: VoiceAgentCall): string[] =>
    call
      .tools({ provider: 'elevenlabs', handoff: 'auto', lookBack: true, switchChat: true })
      .map((t) => t.name);
  const attach = (call: VoiceAgentCall, reloadTools: () => string | null): void =>
    call.attach({
      speakAbout: () => undefined,
      isIdle: () => true,
      playbackLeftMs: () => 0,
      unspoken: () => '',
      reloadTools,
    });

  it('gives the provider the new tools when the server announces them', async () => {
    const { state, call } = open(() => null);
    await call.loadTools();
    expect(names(call)).not.toContain('home__SetLight');
    let reloaded = 0;
    attach(call, () => {
      reloaded++;
      return null;
    });
    state.server.tool('SetLight', 'Set a light', { entity: z.string() }, async () => ({
      content: [{ type: 'text', text: 'ok' }],
    }));
    await vi.waitFor(() => expect(reloaded).toBe(1));
    expect(names(call)).toContain('home__SetLight');
    expect(call.handles('home__SetLight')).toBe(true);
  });

  it('says on the call bar when the provider cannot change tools mid-call', async () => {
    const { state, call, errors } = open(() => null);
    await call.loadTools();
    attach(call, () => 'Gemini cannot change tools during a call; the next call has them');
    state.server.tool('SetLight', 'Set a light', { entity: z.string() }, async () => ({
      content: [{ type: 'text', text: 'ok' }],
    }));
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(errors[0]).toMatch(/home changed its tools: Gemini cannot change tools/);
  });

  it('does nothing when the announced list is the same, and stops after the call closes', async () => {
    const { state, call } = open(() => null);
    await call.loadTools();
    names(call);
    let reloaded = 0;
    attach(call, () => {
      reloaded++;
      return null;
    });
    state.server.sendToolListChanged();
    await new Promise((r) => setTimeout(r, 50));
    expect(reloaded).toBe(0);
    call.close();
    state.server.tool('SetLight', 'Set a light', { entity: z.string() }, async () => ({
      content: [{ type: 'text', text: 'ok' }],
    }));
    await new Promise((r) => setTimeout(r, 50));
    expect(reloaded).toBe(0);
  });
});

describe('mcpFailureText', () => {
  it('says in plain words why a server could not be read', async () => {
    const { mcpFailureText } = await import('../src/audio/voiceTools.js');
    const cmd = {
      name: 'p',
      command: 'npx',
      args: [],
      env: {},
      enabled: true,
      voice: true,
      voiceOff: [],
    };
    const enoent = Object.assign(new Error('spawn npx ENOENT'), { code: 'ENOENT' });
    expect(mcpFailureText(cmd, enoent)).toBe("Can't start: npx isn't installed");
    expect(
      mcpFailureText(
        { name: 'r', url: 'http://x', enabled: true, voice: true, voiceOff: [] } as McpServerConfig,
        new Error('boom'),
      ),
    ).toBe("Can't connect to it");
  });

  it('says what to do when a credential was refused', async () => {
    const { mcpFailureText } = await import('../src/audio/voiceTools.js');
    const { McpCredentialError } = await import('../src/mcpClient.js');
    expect(
      mcpFailureText(
        config(),
        new McpCredentialError('refused', 'Refused its token. Open it and paste a new one'),
      ),
    ).toBe('Refused its token. Open it and paste a new one');
  });
});
