import { HOST_SEARCH_FIELDS_PROTOCOL, type WireEvent } from '@patch/wire';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  configureDelivery,
  useFileChoices,
  useNavStore,
  usePresenceStore,
  useSearchStore,
  type FileChoices,
} from '../../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let sent: WireEvent[] = [];
let shown: FileChoices | null = null;
let tree: ReactTestRenderer | null = null;

function Probe({ query, folder = '/work/app' }: { query: string | null; folder?: string }): null {
  shown = useFileChoices('h1', folder, query);
  return null;
}
const type = (query: string | null, folder?: string): void => {
  act(() => {
    const el = createElement(Probe, { query, ...(folder ? { folder } : {}) });
    if (tree) tree.update(el);
    else tree = create(el);
  });
};
const asked = () => sent.filter((e) => e.type === 'patch.host_search.request');
const answer = (files: string[], folders: string[] = [], done = true): void => {
  act(() => {
    const { searchId } = asked().at(-1)!;
    const { ingest } = useSearchStore.getState();
    ingest({ type: 'patch.host_search.result', searchId, files, folders });
    if (done) ingest({ type: 'patch.host_search.done', searchId, ok: true });
  });
};
const paths = () => shown?.items.map((i) => i.path);

beforeEach(() => {
  sent = [];
  configureDelivery({ send: (e: WireEvent) => void sent.push(e), outbox: {} } as never);
  usePresenceStore.setState({
    connection: 'connected',
    hosts: {},
    serverProtocol: HOST_SEARCH_FIELDS_PROTOCOL,
  });
  useSearchStore.getState()._reset();
  useNavStore.getState()._reset();
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
});

describe('what an @ menu offers', () => {
  it('is the files opened lately in the chat folder until something is typed, with nothing asked', () => {
    const nav = useNavStore.getState();
    for (const p of ['/work/app/src/a.ts', '/work/app-two/b.ts', '/work/app/top.md'])
      nav.noteOpened('h1', p);
    type('');
    expect(shown?.items).toEqual([
      { path: 'top.md', kind: 'file', name: 'top.md', folder: '' },
      { path: 'src/a.ts', kind: 'file', name: 'a.ts', folder: 'src' },
    ]);
    expect(asked()).toEqual([]);
  });

  it('is nothing for an empty query with no file opened there', () => {
    type('');
    expect(shown).toBeNull();
  });

  it('puts what the query names ahead of what it finds along the path, folders among them', () => {
    type('comp', '/work/app/');
    expect(asked()).toMatchObject([{ root: '/work/app', query: 'comp', folders: true }]);
    expect(shown).toBeNull();
    answer(['components/z.ts', 'src/my-comp.ts'], ['components']);
    expect(paths()).toEqual(['components/', 'src/my-comp.ts', 'components/z.ts']);
  });

  it('keeps the last answer while the next is on its way, then says nothing matched', () => {
    type('a');
    answer(['a.ts']);
    type('ab');
    expect(paths()).toEqual(['a.ts']);
    answer([]);
    expect(shown).toEqual({ items: [], error: null });
  });

  it('never shows an answer to a search something else ran', () => {
    type('a');
    act(() =>
      useSearchStore.getState().start({ hostId: 'h1', root: '/', kind: 'names', query: 'a' }),
    );
    answer(['other.ts']);
    expect(shown).toBeNull();
  });

  it('ends the host’s listing when the menu closes', () => {
    type('a');
    const { indexId } = asked()[0]!;
    type(null);
    expect(sent.at(-1)).toEqual({ type: 'patch.host_search.close', hostId: 'h1', indexId });
    expect(shown).toBeNull();
  });

  it('says the host is away rather than asking it, and why a search failed', () => {
    type('a');
    act(() => {
      const { searchId } = asked()[0]!;
      useSearchStore.getState().ingest({
        type: 'patch.host_search.done',
        searchId,
        ok: false,
        error: { code: 'not_found', message: 'nothing at /work/app' },
      });
    });
    expect(shown).toEqual({ items: [], error: 'nothing at /work/app' });
    act(() => usePresenceStore.getState().setHostOnline('h1', false));
    expect(shown).toEqual({ items: [], error: 'This host is offline' });
  });
});
