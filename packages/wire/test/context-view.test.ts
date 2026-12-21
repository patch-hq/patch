import { describe, expect, it } from 'vitest';
import {
  type ContextItem,
  type ContextManifest,
  contextGroupOf,
  gradeChip,
  groupContext,
  sizeLabel,
  ownerLabel,
} from '../src/index.js';

const item = (over: Partial<ContextItem>): ContextItem => ({
  id: 'x',
  kind: 'patch_prompt',
  owner: 'patch',
  grade: 'exact',
  label: 'X',
  source: '',
  ...over,
});

describe('grouping what the agent received', () => {
  it('puts each item with its source, in the order of the panel, leaving out empty sections', () => {
    const manifest: ContextManifest = {
      provider: 'claude',
      capturedAt: 1,
      items: [
        item({ id: 'provider.init', kind: 'provider', owner: 'provider', grade: 'reported' }),
        item({ id: 'file.a', kind: 'file', owner: 'user', grade: 'listed' }),
        item({ id: 'mcp.x', kind: 'mcp_server', owner: 'third_party', grade: 'listed' }),
        item({ id: 'tools.patch', kind: 'tool' }),
        item({ id: 'prompt.agent.tools-guidance', kind: 'patch_prompt' }),
        item({ id: 'note.1', kind: 'note' }),
      ],
    };
    expect(groupContext(manifest).map((s) => [s.group, s.items.map((i) => i.id)])).toEqual([
      ['Patch instructions', ['prompt.agent.tools-guidance']],
      ['Tools', ['tools.patch']],
      ['MCP servers', ['mcp.x']],
      ['Files and skills', ['file.a']],
      ['Notes this turn', ['note.1']],
      ["Provider's own", ['provider.init']],
    ]);
  });

  it('a prompt that was not sent stays with the prompts, and a removed native tool with the tools', () => {
    expect(contextGroupOf(item({ id: 'prompt.agent.x', kind: 'not_sent' }))).toBe(
      'Patch instructions',
    );
    expect(contextGroupOf(item({ id: 'tools.native-removals', kind: 'not_sent' }))).toBe('Tools');
  });
});

describe('the grade chip', () => {
  it('says how much Patch knows', () => {
    expect(gradeChip(item({ grade: 'exact' })).label).toBe('Exact');
    expect(gradeChip(item({ grade: 'reported' })).label).toBe('Reported');
    expect(gradeChip(item({ grade: 'listed' })).label).toBe('Listed');
    expect(gradeChip(item({ grade: 'not_visible' })).label).toBe('Not visible');
  });

  it('a capture that failed is Unavailable, whatever its grade', () => {
    expect(gradeChip(item({ grade: 'exact', error: 'EACCES' }))).toEqual({
      label: 'Unavailable',
      tone: 'bad',
    });
  });

  it('an item that was not sent says so', () => {
    expect(gradeChip(item({ kind: 'not_sent' })).label).toBe('Not sent');
  });

  it('shows a grade a newer host sends as it came', () => {
    expect(gradeChip(item({ grade: 'measured' as never })).label).toBe('measured');
  });
});

describe('size', () => {
  it('reads in bytes, KB and MB', () => {
    expect(sizeLabel(12)).toBe('12 B');
    expect(sizeLabel(2048)).toBe('2.0 KB');
    expect(sizeLabel(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

describe('owners', () => {
  it('names the owners it knows and shows the rest as they came', () => {
    expect(ownerLabel('patch')).toBe('Patch');
    expect(ownerLabel('somebody-new')).toBe('somebody-new');
  });
});

describe('groups', () => {
  it('puts provider context with the provider and an unknown kind with the instructions', () => {
    expect(contextGroupOf(item({ kind: 'provider_context' }))).toBe("Provider's own");
    expect(contextGroupOf(item({ kind: 'from-the-future' as never }))).toBe('Patch instructions');
  });
});
