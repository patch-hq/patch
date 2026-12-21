import { expect, it } from 'vitest';
import { create } from 'zustand';
import { createSideThreadsCore, DRAFT_TAB_ID, type SideThreadsCore } from '../src/index.js';

const draft = { seq: 3, quotedMessage: 'hello' };

it('holds a draft tab until its branch exists, then swaps to it; a branch it did not ask for leaves the draft', () => {
  const s = create<SideThreadsCore>((set) => createSideThreadsCore(set));
  s.getState().openDraft('c1', draft);
  expect(s.getState().activeTabByChatId['c1']).toBe(DRAFT_TAB_ID);
  s.getState().openThread('c1', 'b9');
  expect(s.getState().draftByChatId['c1']).toEqual(draft);
  s.getState().expectNewTab('c1');
  s.getState().openThread('c1', 'b1');
  expect(s.getState()).toMatchObject({ activeTabByChatId: { c1: 'b1' }, draftByChatId: {} });
  s.getState().openDraft('c1', draft);
  s.getState().closeDraft('c1');
  s.getState().expectNewTab('c1');
  s.getState().cancelNewTab('c1');
  s.getState().setActiveTab('c1', 'b2');
  expect(s.getState()).toMatchObject({
    draftByChatId: {},
    pendingNewTab: {},
    activeTabByChatId: { c1: 'b2' },
  });
});

it('tells a surface’s own panel, in the same update, that a tab was opened', () => {
  const s = create<SideThreadsCore & { panel: string | null }>((set) => ({
    ...createSideThreadsCore<{ panel: string | null }>(set, (_s, chatId, tab) => ({
      panel: `${chatId}:${tab}`,
    })),
    panel: null,
  }));
  s.getState().openThread('c1', 'b1');
  expect(s.getState().panel).toBe('c1:b1');
  s.getState().openDraft('c1', draft);
  expect(s.getState().panel).toBe(`c1:${DRAFT_TAB_ID}`);
});
