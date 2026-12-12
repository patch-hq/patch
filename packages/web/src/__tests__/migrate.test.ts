import { describe, expect, it, vi } from 'vitest';
import { fromLegacy, readV3 } from '../layout/legacy.js';
import { readV2 } from '../layout/migrate.js';
import { decodeLayout, encodeLayout } from '../layout/persist.js';
import { LayoutCorruptError } from '../layout/read.js';
import { violation } from '../model/invariants.js';
import { focusedSubject, focusedWorkspace, tabsOf } from '../model/select.js';
import { refKey } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import type { Layout, Ref } from '../model/types.js';
import multi from './fixtures/layout-v2-multi.json';
import single from './fixtures/layout-v2-single.json';
import splits from './fixtures/layout-v2-split.json';
import { chat, file, jobs } from './layoutFixtures.js';
import { v3, v3Group, v3Split, v3Tab } from './legacyPayloads.js';

const migrate3 = (payload: unknown): Layout => fromLegacy(readV3(payload));
const migrate2 = (payload: unknown): Layout => fromLegacy(readV2(structuredClone(payload)));
const refs = (l: Layout, workspaceId: string): Ref[] =>
  l.workspaces[workspaceId]!.tabs.map((t) => t.ref);
const shownRefs = (l: Layout): Ref[][] => groupsOf(l.root).map((g) => refs(l, g.workspaceId));

describe('v3', () => {
  it('a chat group becomes the chat’s workspace, tabs kept in order with their ids', () => {
    const out = migrate3(
      v3(v3Group('g', [v3Tab('t1', chat('a')), v3Tab('t2', file('a', '/x'))], 1), 'g'),
    );
    expect(shownRefs(out)).toEqual([[chat('a'), file('a', '/x')]]);
    expect(focusedSubject(out)).toEqual(chat('a'));
    expect(focusedWorkspace(out).activeId).toBe('t2');
    expect(violation(out)).toBeUndefined();
  });

  it('takes each tab’s current ref from its history; the history itself is not carried', () => {
    const out = migrate3(v3(v3Group('g', [v3Tab('t', chat('b'), [chat('a')])]), 'g'));
    expect(shownRefs(out)).toEqual([[chat('b')]]);
    expect(out.history.entries).toHaveLength(1);
  });

  it('a group with no chat tab gets one at the front and keeps its active tab', () => {
    const out = migrate3(
      v3(
        v3Group('g', [
          v3Tab('t1', file('a', '/x')),
          v3Tab('t2', { kind: 'terminal', chatId: 'a' }),
        ]),
        'g',
      ),
    );
    expect(focusedSubject(out)).toEqual(chat('a'));
    expect(shownRefs(out)[0]!.map((r) => r.kind)).toEqual(['chat', 'file', 'terminal']);
    expect(focusedWorkspace(out).activeId).toBe('t1');
  });

  it('moves the subject’s own tab to the front', () => {
    const out = migrate3(
      v3(v3Group('g', [v3Tab('t1', file('a', '/x')), v3Tab('t2', chat('a'))]), 'g'),
    );
    expect(shownRefs(out)).toEqual([[chat('a'), file('a', '/x')]]);
  });

  it('a group on Jobs keeps its job tabs under Jobs', () => {
    const out = migrate3(
      v3(v3Group('g', [v3Tab('t1', jobs), v3Tab('t2', { kind: 'job', jobId: 'j' })], 1), 'g'),
    );
    expect(focusedSubject(out)).toEqual(jobs);
    expect(shownRefs(out)[0]).toHaveLength(2);
  });

  it('when an earlier group owns a group’s subject, the next free tab’s home is used', () => {
    const out = migrate3(
      v3(
        v3Split(
          's',
          'row',
          v3Group('g1', [v3Tab('a1', chat('a'))]),
          v3Group('g2', [v3Tab('f', file('a', '/x')), v3Tab('b1', chat('b'))]),
        ),
        'g2',
      ),
    );
    expect(groupsOf(out.root)).toHaveLength(2);
    expect(shownRefs(out)[1]).toEqual([chat('b'), file('a', '/x')]);
    expect(focusedWorkspace(out).activeId).toBe('f');
  });

  it('two groups on one chat merge into the first, deduped, and the second goes', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const out = migrate3(
      v3(
        v3Split(
          's',
          'row',
          v3Group('g1', [v3Tab('a1', chat('a')), v3Tab('x1', file('a', '/x'))]),
          v3Group('g2', [
            v3Tab('a2', chat('a')),
            v3Tab('x2', file('a', '/x')),
            v3Tab('y2', file('a', '/y')),
          ]),
        ),
        'g2',
      ),
    );
    expect(groupsOf(out.root).map((g) => g.id)).toEqual(['g1']);
    expect(shownRefs(out)).toEqual([[chat('a'), file('a', '/x'), file('a', '/y')]]);
    expect(out.focusedGroupId).toBe('g1');
    expect(info).toHaveBeenCalledOnce();
    expect(violation(out)).toBeUndefined();
    info.mockRestore();
  });

  it('a split whose groups all merge away disappears', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const out = migrate3(
      v3(
        v3Split(
          'r',
          'row',
          v3Group('g1', [v3Tab('a1', chat('a'))]),
          v3Split(
            'c',
            'column',
            v3Group('g2', [v3Tab('a2', chat('a'))]),
            v3Group('g3', [v3Tab('a3', chat('a'))]),
          ),
        ),
        'g1',
      ),
    );
    expect(out.root.type).toBe('group');
    vi.restoreAllMocks();
  });

  it('every empty group is its own new-chat draft', () => {
    const out = migrate3(v3(v3Split('s', 'row', v3Group('g1', []), v3Group('g2', [])), 'g2'));
    expect(shownRefs(out).map((r) => r[0]!.kind)).toEqual(['newChat', 'newChat']);
    expect(new Set(shownRefs(out).map((r) => refKey(r[0]!))).size).toBe(2);
    expect(out.focusedGroupId).toBe('g2');
  });

  it('keeps pending jumps, group ids and focus', () => {
    const out = migrate3(v3(v3Group('g', [{ ...v3Tab('t', chat('a')), pendingSeq: 5 }]), 'g'));
    expect(tabsOf(out)[0]).toMatchObject({ id: 't', pendingSeq: 5 });
    expect(out.focusedGroupId).toBe('g');
  });

  it('round trips through v4', () => {
    const out = migrate3(
      v3(v3Group('g', [v3Tab('t', chat('a')), v3Tab('u', file('a', '/x'))]), 'g'),
    );
    expect(decodeLayout(JSON.parse(encodeLayout(out)))).toEqual(out);
  });

  it('a history cursor outside a tab’s history is loud', () => {
    const bad = v3(v3Group('g', [{ ...v3Tab('t', chat('a')), at: 4 }]), 'g');
    expect(() => readV3(bad)).toThrow(LayoutCorruptError);
  });
});

describe('v2', () => {
  it('a single group: its tabs under the chat, active tab and focus kept', () => {
    const out = migrate2(single);
    expect(shownRefs(out)).toEqual([[chat('c1'), file('c1', '/repo/src/a.ts')]]);
    expect(out.focusedGroupId).toBe(single.groups[0]!.root.id);
    expect(
      focusedWorkspace(out).tabs.find((t) => t.id === focusedWorkspace(out).activeId)!.ref.kind,
    ).toBe('file');
  });

  it.each([
    ['splits', splits],
    ['several groups with stashed layouts', multi],
  ])('%s: a valid layout that survives a v4 save and load', (_, payload) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const out = migrate2(payload);
    expect(violation(out)).toBeUndefined();
    expect(decodeLayout(JSON.parse(encodeLayout(out)))).toEqual(out);
    info.mockRestore();
  });

  it('drops the artifact url and stashed layouts, keeps the live artifact tab', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const out = migrate2(splits);
    expect(tabsOf(out).map((t) => t.ref)).toContainEqual({
      kind: 'artifact',
      chatId: 'c1',
      artifactId: 'art1',
    });
    expect(JSON.stringify(out)).not.toContain('sig=');
    expect(JSON.stringify(migrate2(multi))).not.toContain('terminal');
    vi.restoreAllMocks();
  });

  it('is loud about an unreadable payload', () => {
    expect(() => readV2({ groups: 3 })).toThrow(LayoutCorruptError);
  });
});
