// A tool's schema in each voice provider's format, against the real schemas of the
// Home Assistant and Chrome DevTools MCP servers (captured in fixtures/mcp-schemas).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  providerSchema,
  UnsupportedToolSchema,
  type VoiceProvider,
} from '../src/audio/toolSchemas.js';

type Tool = { name: string; inputSchema: Record<string, unknown> };
const load = (f: string): Tool[] =>
  JSON.parse(readFileSync(new URL(`./fixtures/mcp-schemas/${f}.json`, import.meta.url), 'utf8'));
const homeAssistant = load('home-assistant');
const chromeDevtools = load('chrome-devtools');
const providers: VoiceProvider[] = ['elevenlabs', 'gemini', 'openai'];

type J = Record<string, any>;

/** Every keyword ElevenLabs rejected or would: anything outside what it takes. */
function elevenProblems(node: J, path: string, root = true): string[] {
  const out: string[] = [];
  const allowed = ['type', 'description', 'enum', 'properties', 'required', 'items'];
  for (const k of Object.keys(node)) if (!allowed.includes(k)) out.push(`${path}: ${k}`);
  if (!root && (typeof node.description !== 'string' || node.description === ''))
    out.push(`${path}: no description`);
  for (const [k, v] of Object.entries<J>(node.properties ?? {}))
    out.push(...elevenProblems(v, `${path}.${k}`, false));
  if (node.items) out.push(...elevenProblems(node.items, `${path}[]`, false));
  return out;
}

describe('the real MCP schemas', () => {
  /** The tools a provider cannot take, by name. */
  const leftOut = (tools: Tool[], p: VoiceProvider): string[] =>
    tools
      .filter((t) => {
        try {
          providerSchema(p, t.inputSchema);
          return false;
        } catch (err) {
          if (!(err instanceof UnsupportedToolSchema)) throw err;
          return true;
        }
      })
      .map((t) => t.name);

  it('Home Assistant: all 26 tools convert for OpenAI; ElevenLabs and Gemini take the two with an untyped argument as text', () => {
    expect(homeAssistant).toHaveLength(26);
    expect(leftOut(homeAssistant, 'openai')).toEqual([]);
    expect(leftOut(homeAssistant, 'elevenlabs')).toEqual([]);
    expect(leftOut(homeAssistant, 'gemini')).toEqual([]);
  });

  it('Chrome DevTools: every tool converts for every provider', () => {
    expect(chromeDevtools.length).toBeGreaterThan(20);
    for (const p of providers) expect(leftOut(chromeDevtools, p)).toEqual([]);
  });

  for (const [label, tools] of [
    ['Home Assistant', homeAssistant],
    ['Chrome DevTools', chromeDevtools],
  ] as const) {
    it(`${label}: ElevenLabs gets only what it takes, everything described`, () => {
      for (const t of tools) {
        if (leftOut([t], 'elevenlabs').length > 0) continue;
        const e = providerSchema('elevenlabs', t.inputSchema);
        expect(elevenProblems(e, t.name)).toEqual([]);
      }
    });
  }

  it('describes list items that had no description (the 422 on domain)', () => {
    const t = homeAssistant.find((x) => x.name === 'fan__HassFanSetSpeed')!;
    const e = providerSchema('elevenlabs', t.inputSchema) as J;
    expect(e.properties.domain.description).toBeTruthy();
    expect(e.properties.domain.items.description).toBeTruthy();
    expect(e.properties.domain.items.enum).toEqual(['fan']);
  });

  it('merges allOf into one type with its bounds', () => {
    const t = homeAssistant.find((x) => x.name === 'fan__HassFanSetSpeed')!;
    const o = providerSchema('openai', t.inputSchema) as J;
    expect(o.properties.percentage).toMatchObject({ type: 'integer', minimum: 0, maximum: 100 });
    const e = providerSchema('elevenlabs', t.inputSchema) as J;
    expect(e.properties.percentage.type).toBe('integer');
    expect(e.properties.percentage.description).toMatch(/0 to 100/);
    expect(e.required).toEqual(['percentage']);
  });

  it('takes the first variant of a union and describes the others', () => {
    const t = homeAssistant.find((x) => x.name === 'homeassistant__GetLiveContext')!;
    const e = providerSchema('elevenlabs', t.inputSchema) as J;
    expect(e.properties.domain.type).toBe('string');
    expect(e.properties.domain.description).toMatch(/Also accepts a list of a string/);
    const v = homeAssistant.find((x) => x.name === 'media_player__HassSetVolumeRelative')!;
    const ev = providerSchema('elevenlabs', v.inputSchema) as J;
    expect(ev.properties.volume_step.enum).toEqual(['down', 'up']);
    expect(ev.properties.volume_step.description).toMatch(/an integer \(-100 to 100\)/);
  });
});

describe('schema forms', () => {
  it('merges a union of enums of one type into one enum', () => {
    const s = {
      type: 'object',
      properties: {
        mode: {
          anyOf: [
            { type: 'string', enum: ['a'] },
            { type: 'string', enum: ['b'] },
          ],
        },
      },
    };
    expect((providerSchema('elevenlabs', s) as J).properties.mode.enum).toEqual(['a', 'b']);
  });

  it('drops null from a union and marks the property nullable where the provider can say so', () => {
    const s = {
      type: 'object',
      properties: {
        colorScheme: { anyOf: [{ type: 'string', enum: ['dark', 'light'] }, { type: 'null' }] },
      },
    };
    const e = providerSchema('elevenlabs', s) as J;
    expect(e.properties.colorScheme).toMatchObject({ type: 'string', enum: ['dark', 'light'] });
    expect(JSON.stringify(e)).not.toContain('null');
    const g = providerSchema('gemini', s) as J;
    expect(g.properties.colorScheme).toMatchObject({ type: 'STRING', nullable: true });
    expect((providerSchema('openai', s) as J).properties.colorScheme.type).toEqual([
      'string',
      'null',
    ]);
  });

  it('follows $ref into $defs', () => {
    const s = {
      type: 'object',
      properties: { where: { $ref: '#/$defs/place' } },
      $defs: { place: { type: 'string', description: 'A place' } },
    };
    expect((providerSchema('elevenlabs', s) as J).properties.where.description).toBe('A place');
  });

  it('gemini: upper-case types, no additionalProperties, no unsupported formats', () => {
    const g = providerSchema('gemini', {
      type: 'object',
      additionalProperties: false,
      properties: {
        entity: { type: 'string', format: 'uri' },
        when: { type: 'string', format: 'date-time' },
        level: { type: ['integer', 'null'], minimum: 0 },
        names: { type: 'array', items: { type: 'string' } },
      },
      required: ['entity'],
    }) as J;
    expect(g.type).toBe('OBJECT');
    expect(g.additionalProperties).toBeUndefined();
    expect(g.properties.entity.format).toBeUndefined();
    expect(g.properties.when.format).toBe('date-time');
    expect(g.properties.level).toMatchObject({ type: 'INTEGER', nullable: true, minimum: 0 });
    expect(g.properties.names.items.type).toBe('STRING');
  });

  it('says a non-string enum in words, as no provider takes one', () => {
    const e = providerSchema('elevenlabs', {
      type: 'object',
      properties: { n: { type: 'integer', enum: [1, 2] } },
    }) as J;
    expect(e.properties.n.enum).toBeUndefined();
    expect(e.properties.n.description).toMatch(/One of: 1, 2/);
  });

  it('a tool with no arguments is an empty object', () => {
    expect(providerSchema('elevenlabs', { type: 'object' })).toEqual({
      type: 'object',
      properties: {},
      required: [],
    });
  });

  it('refuses what a provider cannot take, naming where', () => {
    const free = {
      type: 'object',
      properties: { attrs: { type: 'object', additionalProperties: { type: 'string' } } },
    };
    expect(() => providerSchema('elevenlabs', free)).toThrow(UnsupportedToolSchema);
    expect(() => providerSchema('gemini', free)).toThrow(/arguments\.attrs/);
    expect(() => providerSchema('openai', free)).not.toThrow();
    const loop = {
      type: 'object',
      properties: { a: { $ref: '#/$defs/n' } },
      $defs: { n: { $ref: '#/$defs/n' } },
    };
    expect(() => providerSchema('openai', loop)).toThrow(/refers to itself/);
    const anything = { type: 'object', properties: { a: { description: 'any' } } };
    expect((providerSchema('elevenlabs', anything) as J).properties.a).toMatchObject({
      type: 'string',
      description: expect.stringContaining('any'),
    });
    expect((providerSchema('gemini', anything) as J).properties.a.type).toBe('STRING');
    expect((providerSchema('openai', anything) as J).properties.a).toEqual({ description: 'any' });
  });
});
