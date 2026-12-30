// What each host offers as models, kept by the server (spec/02 § Model catalogue).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { createHostAsks } from '../src/host-asks.js';
import { ModelCatalogues } from '../src/model-catalogues.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

type Model = { id: string; label: string; backend: string };
const model = (id: string): Model => ({ id, label: id, backend: 'claude-code' });
const failure = {
  backend: 'claude-code',
  code: 'oauth_unavailable' as const,
  message: 'no credential',
};

describe('model catalogues', () => {
  let dir: string;
  let link: InProcessHostLink;
  let asked: Array<{ hostId: string; requestId: string }>;
  /** What a host says to the next ask; `undefined` leaves it unanswered. */
  let answer: (hostId: string, requestId: string) => WireEvent | undefined;
  let logger: { warn: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let next = 0;

  const good = (hostId: string, requestId: string, ids: string[], fetchedAt = 'T1'): WireEvent => ({
    type: 'patch.models.response',
    requestId,
    hostId,
    models: ids.map(model),
    errors: [],
    fetchedAt,
  });
  const failed = (hostId: string, requestId: string): WireEvent => ({
    type: 'patch.models.response',
    requestId,
    hostId,
    models: [],
    errors: [failure],
  });
  const make = () =>
    new ModelCatalogues({
      dir: join(dir, 'model-catalogues'),
      hostLink: link,
      hostAsks: createHostAsks({
        hostLink: link,
        idGenerator: () => `r${++next}`,
        logger: logger as never,
        refuseAway: (hostId) => ({ error: 'host_offline', message: 'away', hostId }),
      }),
      logger: logger as never,
    });
  const accountsChanged = (hostId: string) =>
    link.emit(
      { type: 'host.account', hostId, backendId: 'claude-code', connected: true } as WireEvent,
      hostId,
    );
  const settle = () => new Promise((r) => setImmediate(r));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'model-catalogues-'));
    link = new InProcessHostLink();
    link.addOnlineHost('h1');
    asked = [];
    answer = () => undefined;
    logger = { warn: vi.fn(), error: vi.fn() };
    const sendTo = link.sendTo.bind(link);
    link.sendTo = (_hostId, surfaceId, event) => {
      sendTo(_hostId, surfaceId, event);
      if (event.type !== 'patch.models.request') return true;
      asked.push({ hostId: event.hostId, requestId: event.requestId });
      setImmediate(() => {
        const reply = answer(event.hostId, event.requestId);
        if (reply) void link.emit(reply, event.hostId);
      });
      return true;
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers an offline host from its saved list, and the list survives a restart', async () => {
    answer = (h, r) => good(h, r, ['a', 'b'], '2026-08-03T09:00:00.000Z');
    const catalogues = make();
    await catalogues.read('h1');
    link.dropOnlineHost('h1');

    const offline = await catalogues.read('h1');
    expect(offline).toMatchObject({ hostId: 'h1', fetchedAt: '2026-08-03T09:00:00.000Z' });
    expect((offline as { models: Model[] }).models.map((m) => m.id)).toEqual(['a', 'b']);
    expect(asked).toHaveLength(1);

    const restarted = await make().read('h1');
    expect(restarted).toEqual(offline);
  });

  it('an offline host with nothing saved is unanswered, at once', async () => {
    link.dropOnlineHost('h1');
    expect(await make().read('h1')).toBe('unanswered');
    expect(asked).toHaveLength(0);
  });

  it('every good answer replaces the saved one', async () => {
    const catalogues = make();
    answer = (h, r) => good(h, r, ['a', 'b'], 'T1');
    await catalogues.read('h1');
    answer = (h, r) => good(h, r, ['c'], 'T2');
    await catalogues.read('h1');
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toMatchObject({ models: [model('c')], fetchedAt: 'T2' });
  });

  it('an answer of errors only keeps the saved models and brings the errors', async () => {
    const catalogues = make();
    answer = (h, r) => good(h, r, ['a'], 'T1');
    await catalogues.read('h1');
    answer = failed;
    expect(await catalogues.read('h1')).toEqual({
      hostId: 'h1',
      models: [model('a')],
      errors: [failure],
      fetchedAt: 'T1',
    });
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toMatchObject({ models: [model('a')], errors: [] });
  });

  it('a host that now offers nothing replaces its saved list', async () => {
    const catalogues = make();
    answer = (h, r) => good(h, r, ['a']);
    await catalogues.read('h1');
    answer = (h, r) => good(h, r, []);
    await catalogues.read('h1');
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toMatchObject({ models: [], errors: [] });
  });

  it('an answer of errors only with nothing saved is the errors', async () => {
    answer = failed;
    expect(await make().read('h1')).toEqual({ hostId: 'h1', models: [], errors: [failure] });
  });

  it('an online host that does not answer is served from its saved list and the silence is logged', async () => {
    vi.useFakeTimers();
    const catalogues = make();
    answer = (h, r) => good(h, r, ['a'], 'T1');
    const first = catalogues.read('h1');
    await vi.advanceTimersByTimeAsync(1);
    await first;

    answer = () => undefined;
    const silent = catalogues.read('h1');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await silent).toMatchObject({ models: [model('a')], fetchedAt: 'T1' });
    expect(logger.warn).toHaveBeenCalledWith(
      { type: 'patch.models.request', requestId: expect.any(String), peerId: 'h1' },
      'ask: timeout',
    );
  });

  it('an online host that does not answer with nothing saved is unanswered', async () => {
    vi.useFakeTimers();
    const read = make().read('h1');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await read).toBe('unanswered');
  });

  it('a host reporting its accounts is asked, and its list saved before anyone reads', async () => {
    answer = (h, r) => good(h, r, ['a'], 'T1');
    const catalogues = make();
    await accountsChanged('h1');
    await settle();
    await settle();
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toMatchObject({ models: [model('a')] });
  });

  it('an older ask answering after a newer one does not replace it', async () => {
    const catalogues = make();
    const held: Array<() => void> = [];
    link.sendTo = (_hostId, _s, event) => {
      if (event.type === 'patch.models.request') {
        const ids = held.length === 0 ? ['old'] : ['new'];
        held.push(() => void link.emit(good('h1', event.requestId, ids), 'h1'));
      }
      return true;
    };
    await accountsChanged('h1');
    await accountsChanged('h1');
    expect(held).toHaveLength(2);
    held[1]!();
    await settle();
    held[0]!();
    await settle();
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toMatchObject({ models: [model('new')] });
  });

  it('reads that overlap share one ask', async () => {
    answer = (h, r) => good(h, r, ['a']);
    const catalogues = make();
    await Promise.all(Array.from({ length: 20 }, () => catalogues.read('h1')));
    expect(asked).toHaveLength(1);
  });

  it('forgets a host: its list, its file, and an answer still on its way', async () => {
    const catalogues = make();
    answer = (h, r) => good(h, r, ['a']);
    await catalogues.read('h1');
    const file = join(dir, 'model-catalogues');
    expect(readdirSync(file)).toHaveLength(1);
    catalogues.forget('h1');
    expect(readdirSync(file)).toHaveLength(0);
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toBe('unanswered');

    link.addOnlineHost('h1');
    const pending = catalogues.read('h1');
    catalogues.forget('h1');
    await pending;
    expect(readdirSync(file)).toHaveLength(0);
  });

  it('refuses a list that is too large, and saves nothing', async () => {
    const catalogues = make();
    answer = (h, r) =>
      good(
        h,
        r,
        Array.from({ length: 5_001 }, (_, i) => `m${i}`),
      );
    expect(await catalogues.read('h1')).toBe('unanswered');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, 'model-catalogues'))).toBe(false);
  });

  it('logs a file it cannot read and carries on without it', async () => {
    const files = join(dir, 'model-catalogues');
    answer = (h, r) => good(h, r, ['a']);
    await make().read('h1');
    writeFileSync(join(files, 'h2.json'), '{not json');
    const catalogues = make();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ file: 'h2.json' }),
      'model list file ignored',
    );
    link.dropOnlineHost('h1');
    expect(await catalogues.read('h1')).toMatchObject({ models: [model('a')] });
    expect(await catalogues.read('h2')).toBe('unanswered');
  });

  it('starts without its saved lists when the folder cannot be listed', async () => {
    writeFileSync(join(dir, 'model-catalogues'), 'a file, not a folder');
    const catalogues = make();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ dir: join(dir, 'model-catalogues') }),
      'saved model lists ignored',
    );
    answer = (h, r) => good(h, r, ['a']);
    expect(await catalogues.read('h1')).toMatchObject({ models: [model('a')] });
  });

  it('keeps a list for each of many hosts', async () => {
    answer = (h, r) =>
      good(
        h,
        r,
        Array.from({ length: 200 }, (_, i) => `${h}-${i}`),
      );
    const catalogues = make();
    for (let i = 0; i < 100; i++) link.addOnlineHost(`host-${i}`);
    await Promise.all(Array.from({ length: 100 }, (_, i) => catalogues.read(`host-${i}`)));
    const restarted = make();
    for (let i = 0; i < 100; i++) link.dropOnlineHost(`host-${i}`);
    const read = (await restarted.read('host-99')) as { models: Model[] };
    expect(read.models[199]!.id).toBe('host-99-199');
  });
});
