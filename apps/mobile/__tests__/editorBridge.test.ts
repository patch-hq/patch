import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorBridge, FLUSH_TIMEOUT_MS } from '../src/lib/editorBridge';
import type { PageCommand } from '../src/lib/editorPage';

function setup(at?: { line?: number; find?: string }) {
  const sent: PageCommand[] = [];
  const edits: Array<() => string> = [];
  const bridge = new EditorBridge({
    path: '/a/b.md',
    ...(at && { at }),
    send: (c) => sent.push(c),
    edit: (source) => edits.push(source),
    onCursor: vi.fn(),
    onScroll: vi.fn(),
    onChunks: vi.fn(),
    onError: vi.fn(),
  });
  const file = (content: string | null, dirty = false, conflict: string | null = null) =>
    bridge.update({ content, dirty, conflict: conflict === null ? null : { content: conflict } });
  return { bridge, sent, edits, file };
}

describe('opening', () => {
  it('opens once the page is ready and the text is held, at the requested line', () => {
    const { bridge, sent, file } = setup({ line: 12 });
    file('hello');
    expect(sent).toEqual([]);
    bridge.message({ type: 'ready' });
    expect(sent).toEqual([
      { type: 'open', path: '/a/b.md', doc: 'hello', baseline: null, readOnly: false, line: 12 },
    ]);
  });

  it('waits for the text when the page is ready first, and opens only once', () => {
    const { bridge, sent, file } = setup();
    bridge.message({ type: 'ready' });
    file(null);
    expect(sent).toEqual([]);
    file('x');
    file('x');
    expect(sent.filter((c) => c.type === 'open')).toHaveLength(1);
  });

  it('shows the change view when HEAD arrives, before or after the open', () => {
    const { bridge, sent, file } = setup();
    bridge.setHead('old');
    file('new');
    bridge.message({ type: 'ready' });
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: 'old' });
    bridge.setHead(null);
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: null });
  });
});

describe('opening at a change', () => {
  it('goes to the first line holding the text, and stays at the top when it is not there', () => {
    const open = (find: string) => {
      const { bridge, sent, file } = setup({ find });
      file('one\ntwo\nthree two');
      bridge.message({ type: 'ready' });
      return sent[0];
    };
    expect(open('three')).toMatchObject({ line: 3 });
    expect(open('two')).toMatchObject({ line: 2 });
    expect(open('absent')).not.toHaveProperty('line');
  });
});

describe('typing', () => {
  it('a flush is answered by text the page sent of its own accord', async () => {
    const { bridge, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'dirty' });
    const flushed = bridge.flush();
    bridge.message({ type: 'text', id: 0, text: 'ab' });
    await flushed;
    expect(bridge.text).toBe('ab');
  });

  it('re-arms the save on each change and again when the text arrives', () => {
    const { bridge, edits, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'dirty' });
    expect(edits).toHaveLength(1);
    bridge.message({ type: 'text', id: 0, text: 'ab' });
    expect(edits).toHaveLength(2);
    expect(edits[1]!()).toBe('ab');
    expect(bridge.hasUnsent).toBe(false);
  });

  it('asks the page for text it has not sent, and says nothing when it has it all', async () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    await bridge.flush();
    expect(sent.some((c) => c.type === 'text')).toBe(false);
    bridge.message({ type: 'dirty' });
    const flushed = bridge.flush();
    const ask = sent.find((c) => c.type === 'text') as { id: number };
    bridge.message({ type: 'text', id: ask.id, text: 'typed' });
    await flushed;
    expect(bridge.text).toBe('typed');
  });

  it('does not re-arm the save for text it asked for itself', () => {
    const { bridge, edits, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'dirty' });
    void bridge.flush();
    bridge.message({ type: 'text', id: 1, text: 'ab' });
    expect(edits).toHaveLength(1);
  });
});

describe('the disk moving', () => {
  it('replaces the page text when there is no unsaved text', () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    file('agent wrote this');
    expect(sent.at(-1)).toEqual({ type: 'set', doc: 'agent wrote this' });
  });

  it('leaves the page alone for the echo of its own save', () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'text', id: 0, text: 'ab' });
    const before = sent.length;
    file('ab');
    expect(sent).toHaveLength(before);
  });

  it('leaves the page alone while the user has unsaved text', () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    const before = sent.length;
    file('disk moved', true);
    expect(sent).toHaveLength(before);
  });

  it('shows the disk version as the baseline under a conflict, and HEAD again once it settles', () => {
    const { bridge, sent, file } = setup();
    bridge.setHead('head');
    file('a');
    bridge.message({ type: 'ready' });
    file('a', true, 'on disk');
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: 'on disk' });
    file('on disk', true, null);
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: 'head' });
  });
});

describe('page messages', () => {
  it('relays the cursor, the change count and errors', () => {
    const onCursor = vi.fn();
    const onChunks = vi.fn();
    const onError = vi.fn();
    const bridge = new EditorBridge({
      path: '/x',
      send: () => {},
      edit: () => {},
      onCursor,
      onChunks,
      onError,
    });
    bridge.message({ type: 'cursor', line: 3, col: 4 });
    bridge.message({ type: 'chunks', count: 2 });
    bridge.message({ type: 'error', message: 'boom' });
    expect(onCursor).toHaveBeenCalledWith(expect.objectContaining({ line: 3, col: 4 }));
    expect(onChunks).toHaveBeenCalledWith(2);
    expect(onError).toHaveBeenCalledWith('boom');
  });
});

describe('leaving', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up on a page that never answers, leaves with the last text it sent, and says so', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { bridge, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'dirty' });
    const flushed = bridge.flush();
    await vi.advanceTimersByTimeAsync(FLUSH_TIMEOUT_MS);
    await flushed;
    expect(bridge.text).toBe('a');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not answer'));
    // An answer that comes late is still taken.
    bridge.message({ type: 'text', id: 1, text: 'late' });
    expect(bridge.text).toBe('late');
    warn.mockRestore();
  });

  it('opens on the text a closed editor left unsaved, not on the disk text', () => {
    const { bridge, sent } = setup();
    bridge.update({ content: 'disk', dirty: true, draft: 'my unsaved text', conflict: null });
    bridge.message({ type: 'ready' });
    expect(sent[0]).toMatchObject({ type: 'open', doc: 'my unsaved text' });
    expect(bridge.text).toBe('my unsaved text');
  });

  it('opens on the disk text when the draft is gone', () => {
    const { bridge, sent } = setup();
    bridge.update({ content: 'disk', dirty: false, draft: null, conflict: null });
    bridge.message({ type: 'ready' });
    expect(sent[0]).toMatchObject({ doc: 'disk' });
  });
});
