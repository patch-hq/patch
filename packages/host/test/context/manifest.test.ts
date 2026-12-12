// The manifest builder (BUILD-PLAN § 2): from fixture `init` and context-usage payloads, with every
// item graded, and a part that cannot be captured saying so instead of going missing.

import { describe, expect, it } from 'vitest';
import { PROMPT_CATALOGUE } from '@patch/wire';
import { joinAppended } from '../../src/chat/appendedPrompt.js';
import { buildManifest, manifestHash, parseInit } from '../../src/context/manifest.js';
import { CONTEXT_USAGE, INIT_MESSAGE, inputs, memorySink } from './fixtures.js';

const guidance = PROMPT_CATALOGUE.get('agent.tools-guidance').default;
const byId = <T extends { id: string }>(items: T[], id: string): T | undefined =>
  items.find((i) => i.id === id);

describe('parseInit', () => {
  it('reads the fields the manifest uses from Claude Code’s init message', () => {
    const parsed = parseInit(INIT_MESSAGE);
    expect(parsed).toMatchObject({
      ok: true,
      init: {
        version: '2.1.346',
        model: 'claude-opus-5-5',
        skills: ['deploy', 'plugin-skill'],
        outputStyle: 'default',
      },
    });
  });

  it('refuses an init that lacks its tool list rather than guessing one', () => {
    const { tools: _t, ...rest } = INIT_MESSAGE;
    void _t;
    expect(parseInit(rest)).toEqual({ ok: false, error: 'init carried no tool list' });
  });
});

describe('buildManifest', () => {
  it('Patch’s pieces are exact, and an unedited default stores no text', () => {
    const { sink, texts } = memorySink();
    const { manifest } = buildManifest(
      inputs({ pieces: [{ id: 'agent.tools-guidance', text: guidance }] }),
      sink,
      1,
    );
    const item = byId(manifest.items, 'prompt.agent.tools-guidance')!;
    expect(item).toMatchObject({ kind: 'patch_prompt', grade: 'exact', owner: 'patch' });
    expect(item.hash).toBeUndefined();
    expect(item.bytes).toBe(Buffer.byteLength(guidance, 'utf8'));
    expect([...texts.values()]).not.toContain(guidance);
  });

  it('an edited or filled-in piece is stored once and named by its hash', () => {
    const { sink, texts } = memorySink();
    const { manifest, blobs } = buildManifest(
      inputs({ pieces: [{ id: 'agent.tools-guidance', text: 'My own guidance.' }] }),
      sink,
      1,
    );
    const item = byId(manifest.items, 'prompt.agent.tools-guidance')!;
    expect(item.hash).toBeDefined();
    expect(texts.get(item.hash!)).toBe('My own guidance.');
    expect(blobs).toContain(item.hash);
  });

  it('what the pieces say is what is sent: the join is the provider’s string', () => {
    const pieces = [
      { id: 'agent.tools-guidance', text: guidance },
      { id: 'agent.manager-prompt', text: 'You are the Manager.' },
    ];
    expect(joinAppended(pieces)).toBe(`${guidance}\n\nYou are the Manager.`);
    const { manifest } = buildManifest(inputs({ pieces }), memorySink().sink, 1);
    expect(
      manifest.items.filter((i) => i.promptId !== undefined && i.kind === 'patch_prompt'),
    ).toHaveLength(2);
  });

  it('lists what Claude Code loaded, graded listed or not visible, never exact', () => {
    const { manifest } = buildManifest(inputs(), memorySink().sink, 1);
    expect(byId(manifest.items, 'provider.preset')).toMatchObject({ grade: 'not_visible' });
    expect(byId(manifest.items, 'provider.preset')!.label).toContain('2.1.346');
    expect(byId(manifest.items, 'provider.tools')).toMatchObject({ grade: 'listed' });
    expect(byId(manifest.items, 'skill.plugin-skill')).toMatchObject({ grade: 'listed' });
    expect(byId(manifest.items, 'plugin.reviewer')).toMatchObject({ grade: 'listed' });
    // A name Patch found no file or plugin for is not claimed as a third party's.
    expect(byId(manifest.items, 'skill.deploy')).toMatchObject({ owner: 'provider' });
    expect(byId(manifest.items, 'skill.deploy')!.source).toContain('a folder Patch does not read');
    expect(byId(manifest.items, 'provider.output-style')).toMatchObject({ grade: 'listed' });
  });

  it('marks the MCP servers Patch passed as exact and the one Claude Code found itself as listed', () => {
    const { manifest } = buildManifest(inputs(), memorySink().sink, 1);
    expect(byId(manifest.items, 'mcp.docs')).toMatchObject({
      grade: 'exact',
      owner: 'third_party',
    });
    expect(byId(manifest.items, 'mcp.docs')!.source).toContain('connected');
    expect(byId(manifest.items, 'mcp.figma')).toMatchObject({ grade: 'listed' });
    expect(byId(manifest.items, 'mcp.figma')!.source).toContain('pending');
  });

  it('keeps a server’s instructions as listed, and says when Patch never connected', () => {
    const { sink, texts } = memorySink();
    const { manifest } = buildManifest(
      inputs({ mcpInstructions: { docs: 'Search before you answer.' } }),
      sink,
      1,
    );
    const docs = byId(manifest.items, 'mcp.docs.instructions')!;
    expect(docs.grade).toBe('listed');
    expect(texts.get(docs.hash!)).toBe('Search before you answer.');
    expect(byId(manifest.items, 'mcp.figma.instructions')).toMatchObject({ grade: 'not_visible' });
  });

  it('a server that gave no instructions adds nothing to show', () => {
    const { manifest } = buildManifest(
      inputs({ mcpInstructions: { docs: null } }),
      memorySink().sink,
      1,
    );
    expect(byId(manifest.items, 'mcp.docs.instructions')).toBeUndefined();
  });

  it('reads sizes from a context-usage payload and never invents text', () => {
    const { manifest } = buildManifest(
      inputs({
        usage: CONTEXT_USAGE,
        files: [
          {
            path: '/work/app/CLAUDE.md',
            label: 'CLAUDE.md (folder)',
            kind: 'file',
            owner: 'user',
            origin: 'project CLAUDE.md',
            result: { ok: true, text: '# Rules' },
          },
        ],
      }),
      memorySink().sink,
      1,
    );
    expect(byId(manifest.items, 'file./work/app/CLAUDE.md')).toMatchObject({
      grade: 'listed',
      tokens: 321,
    });
    expect(byId(manifest.items, 'mcp.docs')!.tokens).toBe(200);
    expect(byId(manifest.items, 'provider.section.Tone and style')).toMatchObject({
      grade: 'listed',
      tokens: 410,
    });
    expect(byId(manifest.items, 'skill.plugin-skill')).toMatchObject({
      tokens: 33,
      owner: 'third_party',
    });
  });

  it('a file Patch found but could not read is an item with the error, not a gap', () => {
    const { manifest } = buildManifest(
      inputs({
        files: [
          {
            path: '/work/app/CLAUDE.md',
            label: 'CLAUDE.md (folder)',
            kind: 'file',
            owner: 'user',
            origin: 'project CLAUDE.md',
            result: { ok: false, error: 'EACCES: permission denied' },
          },
        ],
      }),
      memorySink().sink,
      1,
    );
    expect(byId(manifest.items, 'file./work/app/CLAUDE.md')).toMatchObject({
      grade: 'not_visible',
      error: 'EACCES: permission denied',
    });
  });

  it('a capture section that fails becomes an unavailable item and the rest still stand', () => {
    const ok = memorySink().sink;
    // Only the edited prompt's text cannot be kept.
    const sink = (text: string) => {
      if (text === 'edited') throw new Error('disk full');
      return ok(text);
    };
    const { manifest } = buildManifest(
      inputs({ pieces: [{ id: 'agent.tools-guidance', text: 'edited' }] }),
      sink,
      1,
    );
    expect(byId(manifest.items, 'unavailable.Patch prompts')).toMatchObject({
      grade: 'not_visible',
      error: 'disk full',
    });
    expect(byId(manifest.items, 'prompt.agent.tools-guidance')).toBeUndefined();
    expect(byId(manifest.items, 'provider.preset')).toBeDefined();
  });

  it('a start-up message that cannot be read is an unavailable item, not an empty Claude section', () => {
    const { manifest } = buildManifest(
      inputs({ init: { ok: false, error: 'init carried no tool list' } }),
      memorySink().sink,
      1,
    );
    expect(byId(manifest.items, 'unavailable.Start-up report')!.error).toContain(
      'init carried no tool list',
    );
  });

  it('before Claude Code has reported, says so rather than leaving it out', () => {
    const { manifest } = buildManifest(inputs({ init: undefined }), memorySink().sink, 1);
    expect(byId(manifest.items, 'provider.init')).toMatchObject({ grade: 'not_visible' });
  });

  it('an edited Patch tool is exact with its text kept; the unedited tools keep nothing', () => {
    const { sink, texts } = memorySink();
    const { manifest } = buildManifest(
      inputs({ toolEdits: { 'tool.patch_notify': 'Tell the user.' } }),
      sink,
      1,
    );
    const edit = byId(manifest.items, 'prompt.tool.patch_notify')!;
    expect(edit).toMatchObject({ grade: 'exact', owner: 'user' });
    expect(texts.get(edit.hash!)).toBe('Tell the user.');
    expect(byId(manifest.items, 'tools.patch')!.hash).toBeUndefined();
  });

  it('every item has a grade, a label and a unique id', () => {
    const { manifest } = buildManifest(inputs({ usage: CONTEXT_USAGE }), memorySink().sink, 1);
    const ids = manifest.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const i of manifest.items) {
      expect(['exact', 'reported', 'listed', 'not_visible']).toContain(i.grade);
      expect(i.label).not.toBe('');
    }
  });
});

describe('per provider', () => {
  it('ACP: Patch’s prompt pieces are marked not sent, with the reason; the agent’s own prompt is not visible', () => {
    const { manifest } = buildManifest(
      inputs({
        provider: 'acp',
        init: undefined,
        pieces: [{ id: 'agent.tools-guidance', text: guidance }],
      }),
      memorySink().sink,
      1,
    );
    expect(byId(manifest.items, 'prompt.agent.tools-guidance')).toMatchObject({
      kind: 'not_sent',
      grade: 'exact',
    });
    expect(byId(manifest.items, 'prompt.agent.tools-guidance')!.reason).toContain(
      'no system prompt',
    );
    expect(byId(manifest.items, 'tools.native-removals')).toMatchObject({ kind: 'not_sent' });
    expect(byId(manifest.items, 'provider.cwd')).toMatchObject({
      grade: 'exact',
      source: '/work/app',
    });
    expect(byId(manifest.items, 'acp.own')).toMatchObject({ grade: 'not_visible' });
    expect(byId(manifest.items, 'provider.preset')).toBeUndefined();
  });

  it('Codex: the pieces and the skill catalogue are exact; its own instructions are not visible', () => {
    const { sink, texts } = memorySink();
    const { manifest } = buildManifest(
      inputs({
        provider: 'codex',
        init: undefined,
        pieces: [{ id: 'agent.tools-guidance', text: guidance }],
        skillCatalogue: 'Project skills:\n- deploy: ships (/s/deploy/SKILL.md)',
      }),
      sink,
      1,
    );
    expect(byId(manifest.items, 'prompt.agent.tools-guidance')).toMatchObject({
      kind: 'patch_prompt',
      grade: 'exact',
    });
    const cat = byId(manifest.items, 'skill-catalogue')!;
    expect(cat.grade).toBe('exact');
    expect(texts.get(cat.hash!)).toContain('deploy');
    expect(byId(manifest.items, 'codex.own')).toMatchObject({ grade: 'not_visible' });
  });
});

describe('manifestHash', () => {
  it('ignores when it was captured, so an unchanged capture is not a new one', () => {
    const a = buildManifest(inputs(), memorySink().sink, 1).manifest;
    const b = buildManifest(inputs(), memorySink().sink, 99999).manifest;
    expect(manifestHash(a)).toBe(manifestHash(b));
  });

  it('changes when anything shown changes', () => {
    const a = buildManifest(inputs(), memorySink().sink, 1).manifest;
    const b = buildManifest(
      inputs({ pieces: [{ id: 'agent.tools-guidance', text: 'x' }] }),
      memorySink().sink,
      1,
    ).manifest;
    expect(manifestHash(a)).not.toBe(manifestHash(b));
  });
});
