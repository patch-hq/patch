// A web tab through the real layout store (spec/14 § Links and web tabs): the same URL
// focuses its tab, the page's title lives on the tab and goes with it, and the ref survives
// a save and reload while the live page state does not.

import { describe, it, expect } from 'vitest';
import { decodeLayout, encodeLayout } from '../layout/persist.js';
import { openRef } from '../lib/open.js';
import { findTab, focusedWorkspace } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';

const store = (): ReturnType<typeof useLayoutStore.getState> => useLayoutStore.getState();
const ref = (n: number) => ({ kind: 'web' as const, url: `https://example.com/${n}` });

describe('web tabs in the layout', () => {
  it('opens the same URL once, however many times it is clicked, and many URLs side by side', () => {
    const before = focusedWorkspace(store()).tabs.length;
    for (let i = 0; i < 300; i++) openRef(ref(i % 100), 'add');
    expect(focusedWorkspace(store()).tabs.length).toBe(before + 100);
  });

  it('keeps the page title on the tab, and drops it with the tab', () => {
    openRef(ref(1000), 'add');
    const tab = findTab(store(), ref(1000))!;
    store().setPage(tab.id, { title: 'Page', favicon: 'https://example.com/i.png' });
    expect(findTab(store(), ref(1000))!.page?.title).toBe('Page');
    void store().closeTab(tab.id);
    expect(findTab(store(), ref(1000))).toBeUndefined();
  });

  it('restores the URL after a reload, without the live page state', () => {
    openRef(ref(2000), 'add');
    const tab = findTab(store(), ref(2000))!;
    store().setPage(tab.id, { title: 'Page' });
    const { root, focusedGroupId, workspaces, history } = store();
    const restored = decodeLayout(
      JSON.parse(encodeLayout({ root, focusedGroupId, workspaces, history })),
    );
    const again = findTab(restored, ref(2000))!;
    expect(again.page).toBeUndefined();
  });
});
