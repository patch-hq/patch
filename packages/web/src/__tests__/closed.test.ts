import { beforeEach, describe, expect, it } from 'vitest';
import { CLOSED_CAP } from '../model/closed.js';
import { focusedGroup, focusedRef, focusedWorkspace, visibleRefs } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, groupRefs, jobs, layout, single, split, view, ws } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
const x = view('a', '/x');
const y = view('a', '/y');
const file = (path: string): Ref => ({ kind: 'file', hostId: 'h', path });

beforeEach(() => useLayoutStore.setState(useLayoutStore.getInitialState(), true));

describe('reopening what was closed', () => {
  it('puts a tab back in its place and shows it, newest close first', async () => {
    store().load(single([chat('a'), x, y]));
    await store().closeTab('w1-t1');
    await store().closeTab('w1-t2');
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), y]]);
    expect(focusedRef(store())).toEqual(y);
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), x, y]]);
    expect(focusedRef(store())).toEqual(x);
  });

  it('does nothing when nothing was closed', () => {
    store().load(single([chat('a'), x]));
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), x]]);
  });

  it('brings a closed group back as a group, with its tabs and the one it was on', async () => {
    store().load(
      layout(
        split('s', 'row', group('g1', 'wa'), group('g2', 'wc')),
        'g1',
        ws('wa', [chat('a'), x, y], 1),
        ws('wc', [chat('c')]),
      ),
    );
    await store().closeGroup('g1');
    expect(groupRefs()).toEqual([[chat('c')]]);
    store().reopen();
    expect(groupRefs()).toEqual([[chat('c')], [chat('a'), x, y]]);
    expect(focusedRef(store())).toEqual(x);
  });

  it('brings the only group back in place of the new chat that took over', async () => {
    store().load(single([chat('a'), x]));
    await store().closeTab('w1-t0');
    expect(focusedRef(store()).kind).toBe('newChat');
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), x]]);
  });

  it('brings a group back with its split', async () => {
    store().load(single([chat('a'), x, y]));
    store().moveTab('w1-t2', { tabId: 'w1-t0', edge: 'right' });
    await store().closeGroup(focusedGroup(store()).id);
    store().reopen();
    expect(visibleRefs(store())).toEqual([chat('a'), y]);
  });

  it('returns a tab to its chat when the group has moved on', async () => {
    store().load(single([chat('a'), x, y]));
    await store().closeTab('w1-t1');
    store().place(chat('z'), 'open');
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), x, y]]);
  });

  it('activates the page when it was opened again by hand', async () => {
    store().load(single([chat('a'), x, y]));
    await store().closeTab('w1-t1');
    store().place(x, 'add');
    store().setActive('g1', 'w1-t0');
    store().reopen();
    expect(focusedWorkspace(store()).tabs).toHaveLength(3);
    expect(focusedRef(store())).toEqual(x);
  });

  it('brings all of Close other tabs back at once', async () => {
    store().load(single([chat('a'), x, y, jobs]));
    await store().closeOthers('w1-t2');
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), x, y, jobs]]);
  });

  it('never brings back something that is gone', async () => {
    store().load(single([chat('a'), x, y]));
    await store().closeTab('w1-t1');
    await store().closeWhere((r) => r.kind === 'view' && r.viewId === '/x');
    await store().closeWhere((r) => r.kind === 'view' && r.viewId === '/y');
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a')]]);
  });

  it('follows a file that was renamed while closed', async () => {
    store().load(single([chat('a'), file('/1')]));
    await store().closeTab('w1-t1');
    await store().moveFiles('h', '/1', '/2');
    store().reopen();
    expect(focusedRef(store())).toEqual(file('/2'));
  });

  it('returns a tab to the chat its draft became', async () => {
    const draft: Ref = { kind: 'newChat', draft: 'd' };
    store().load(single([draft, jobs]));
    await store().closeTab('w1-t1');
    store().promote('w1-t0', chat('a'));
    store().reopen();
    expect(groupRefs()).toEqual([[chat('a'), jobs]]);
  });

  it('reopens a discarded tab without its edits', async () => {
    store().load(single([chat('a'), { kind: 'job', jobId: 'j' }]));
    store().setDirty('w1-t1', true);
    const closing = store().closeTab('w1-t1');
    const { useUiStore } = await import('../stores/uiStore.js');
    useUiStore.getState().resolveConfirm(true);
    await closing;
    store().reopen();
    expect(focusedWorkspace(store()).tabs[1]).toEqual({
      id: 'w1-t1',
      ref: { kind: 'job', jobId: 'j' },
    });
  });

  it('keeps the newest closes only', async () => {
    store().load(single([chat('a')]));
    for (let i = 0; i <= CLOSED_CAP; i++) {
      store().place(view('a', `/${i}`), 'add');
      await store().closeTab(focusedWorkspace(store()).activeId);
    }
    expect(store().closed).toHaveLength(CLOSED_CAP);
    expect(store().closed[0]!.tabs[0]!.tab.ref).toEqual(view('a', '/1'));
  });
});
