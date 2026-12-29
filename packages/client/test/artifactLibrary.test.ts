// spec/14 § Artifacts — The library: the lists both surfaces show, and what they do to them.
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  artifactsCopy,
  clearDeviceCopies,
  deleteTemplate,
  openTemplateInChat,
  outbox,
  saveAsTemplate,
  templateDeleteLine,
  usePresenceStore,
  useArtifactList,
  useTemplates,
  type ArtifactList,
  type ArtifactTemplate,
  type LibraryArtifact,
  type TemplateList,
} from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const art = (n: number, title = `Page ${n}`): LibraryArtifact =>
  ({ chatId: 'c', artifactId: `a${n}`, title }) as LibraryArtifact;
const tpl = (used: number): ArtifactTemplate =>
  ({ templateId: 't1', name: 'Meal', hostId: 'h', folder: '/f', used }) as ArtifactTemplate;

let list: ArtifactList;
let templates: TemplateList;
const roots: ReturnType<typeof create>[] = [];
type Ask = Parameters<typeof useArtifactList>[0];
const List = ({ ask }: { ask?: Ask }): null => {
  list = useArtifactList(ask);
  return null;
};
const Templates = (): null => {
  templates = useTemplates();
  return null;
};
const show = async (el: ReturnType<typeof createElement>): Promise<(typeof roots)[number]> => {
  let r!: (typeof roots)[number];
  act(() => void roots.push((r = create(el))));
  await wait(0);
  return r;
};
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const link = (up: boolean): void => {
  act(() => {
    usePresenceStore.setState({ connection: up ? 'connected' : 'disconnected' } as never);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  clearDeviceCopies();
  link(true);
});
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useArtifactList', () => {
  it('asks at once, keeps the answer on the device, and asks again as time passes', async () => {
    const ask = vi.spyOn(api, 'listArtifacts').mockResolvedValue({ total: 1, artifacts: [art(1)] });
    await show(createElement(List));
    expect(list).toMatchObject({ total: 1, error: null, artifacts: [art(1)] });
    expect(artifactsCopy().use.getState().value?.total).toBe(1);
    await wait(10_000);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('shows what the device holds with no connection, and asks for nothing', async () => {
    artifactsCopy().set({ total: 1, artifacts: [art(1)] });
    link(false);
    const ask = vi.spyOn(api, 'listArtifacts');
    await show(createElement(List));
    expect(list.artifacts).toEqual([art(1)]);
    await wait(30_000);
    expect(ask).not.toHaveBeenCalled();
  });

  it('searches what is held until the server answers', async () => {
    const ask = vi
      .spyOn(api, 'listArtifacts')
      .mockResolvedValue({ total: 2, artifacts: [art(1, 'Roast'), art(2, 'Trip')] });
    const r = await show(createElement(List));
    ask.mockResolvedValue({ total: 2, artifacts: [art(1, 'Roast'), art(9, 'Old roast')] });
    act(() => r.update(createElement(List, { ask: { q: ' ROAST ' } })));
    expect(list).toMatchObject({ total: 0, artifacts: [art(1, 'Roast')] });
    await wait(200);
    expect(ask).toHaveBeenLastCalledWith({ q: 'ROAST', templateId: undefined, limit: 60 });
    expect(list.artifacts).toHaveLength(2);
    // The device keeps the whole list, not a search.
    expect(artifactsCopy().use.getState().value?.artifacts[1]).toEqual(art(2, 'Trip'));
  });

  it('asks for the next page once at a time, and stops at the end', async () => {
    const all = Array.from({ length: 70 }, (_, i) => art(i));
    const ask = vi.spyOn(api, 'listArtifacts').mockImplementation(async ({ limit } = {}) => ({
      total: 70,
      artifacts: all.slice(0, limit),
    }));
    link(false);
    await show(createElement(List));
    act(() => list.more());
    link(true);
    await wait(0);
    expect(list.artifacts).toHaveLength(60);
    act(() => list.more());
    act(() => list.more());
    await wait(0);
    expect(list.artifacts).toHaveLength(70);
    act(() => list.more());
    await wait(0);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('holds nothing of a template until the server answers, and says why it could not', async () => {
    artifactsCopy().set({ total: 1, artifacts: [art(1)] });
    const ask = vi.spyOn(api, 'listArtifacts').mockRejectedValueOnce(new Error('HTTP 500'));
    await show(createElement(List, { ask: { templateId: 't1' } }));
    expect(list).toMatchObject({ artifacts: undefined, total: 0, error: 'HTTP 500' });
    ask.mockResolvedValue({ total: 1, artifacts: [art(3)] });
    await act(() => list.refresh());
    expect(list).toMatchObject({ artifacts: [art(3)], error: null });
  });

  it('takes no notice of an answer another has overtaken', async () => {
    const late: { ok(v: unknown): void; no(e: Error): void }[] = [];
    vi.spyOn(api, 'listArtifacts').mockImplementation(
      () => new Promise((ok, no) => late.push({ ok: ok as never, no })),
    );
    await show(createElement(List));
    void list.refresh();
    void list.refresh();
    await act(async () => {
      late[2]!.ok({ total: 1, artifacts: [art(3)] });
      late[0]!.ok({ total: 1, artifacts: [art(1)] });
      late[1]!.no(new Error('late'));
    });
    expect(list).toMatchObject({ artifacts: [art(3)], error: null });
  });
});

describe('templates', () => {
  it('are asked for while there is a connection', async () => {
    const ask = vi.spyOn(api, 'listArtifactTemplates').mockResolvedValue({ templates: [tpl(1)] });
    link(false);
    await show(createElement(Templates));
    expect(templates).toMatchObject({ templates: undefined, error: null, view: 'waiting' });
    link(true);
    await wait(10_000);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(templates.templates).toEqual([tpl(1)]);
  });

  it('are listed again after one is kept or deleted', async () => {
    const ask = vi.spyOn(api, 'listArtifactTemplates').mockResolvedValue({ templates: [] });
    const save = vi
      .spyOn(api, 'saveArtifactTemplate')
      .mockResolvedValue({ templateId: 't2', name: 'x' });
    const drop = vi.spyOn(api, 'deleteArtifactTemplate').mockResolvedValue({ ok: true });
    expect(await saveAsTemplate(art(1))).toBe('t2');
    expect(save).toHaveBeenCalledWith('c', 'a1');
    await deleteTemplate('t2');
    expect(drop).toHaveBeenCalledWith('t2');
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('say what deleting one leaves', () => {
    expect([0, 1, 2].map((n) => templateDeleteLine(tpl(n)))).toEqual([
      'Nothing has been made from it.',
      'The artifact made from it stays.',
      'The 2 artifacts made from it stay.',
    ]);
  });

  it('open in a new chat, told which one it is', async () => {
    link(false);
    void openTemplateInChat(tpl(0), 'new').catch(() => undefined);
    await vi.waitFor(() => expect(outbox.list().length).toBeGreaterThan(0));
    const sent = outbox.list().at(-1) as unknown as { name: string; body: { prompt: string } };
    expect(sent).toMatchObject({
      name: 'chat.spawn',
      body: { chatId: 'new', hostId: 'h', folder: '/f', name: 'Meal template' },
    });
    expect(sent.body.prompt).toContain('templateId t1');
  });
});
