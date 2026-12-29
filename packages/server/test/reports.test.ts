// Reports (spec/01 § Reports, spec/09 § `patch_report`): the agent's report is
// kept, every surface hears the open list, Done is one fact for every surface
// and tells the host the report was seen, and refusals are loud.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { ReportStore } from '../src/reports.js';
import { admitsHost } from '../src/caller/authority.js';
import { ROUTES } from '../src/caller/routes.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const silent = pino({ level: 'silent' });

describe('ReportStore', () => {
  let dir: string;
  let clock: number;
  let n: number;
  const make = () =>
    new ReportStore({
      dir,
      nowMs: () => clock,
      idGenerator: () => `r${++n}`,
      logger: silent,
    });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-reports-'));
    clock = 1000;
    n = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps reports across a restart, newest first', () => {
    const a = make();
    a.add({ chatId: 'c1', title: 'First', body: 'one' });
    clock = 2000;
    a.add({ chatId: 'c2', title: 'Second', body: 'two' });
    const b = make();
    expect(b.open().map((r) => r.title)).toEqual(['Second', 'First']);
    expect(readdirSync(dir).sort()).toEqual(['r1.json', 'r2.json']);
  });

  it('done is for good, and done again changes nothing', () => {
    const s = make();
    const r = s.add({ chatId: 'c1', title: 'T', body: 'B' });
    clock = 5000;
    expect(s.done(r.id).doneAt).toBe(5000);
    clock = 9000;
    expect(s.done(r.id).doneAt).toBe(5000);
    expect(s.open()).toEqual([]);
    expect(make().get(r.id)?.doneAt).toBe(5000);
  });

  it("marks every open report of a chat done, and only that chat's", () => {
    const s = make();
    s.add({ chatId: 'c1', title: 'a', body: 'x' });
    s.add({ chatId: 'c1', title: 'b', body: 'x' });
    s.add({ chatId: 'c2', title: 'c', body: 'x' });
    expect(s.doneForChat('c1')).toEqual(['r1', 'r2']);
    expect(s.hasOpen('c1')).toBe(false);
    expect(s.open().map((r) => r.chatId)).toEqual(['c2']);
    expect(s.doneForChat('c1')).toEqual([]);
  });

  it('pages the done history, newest done first', () => {
    const s = make();
    for (let i = 0; i < 5; i++) {
      const r = s.add({ chatId: 'c1', title: `t${i}`, body: 'x' });
      clock += 10;
      s.done(r.id);
    }
    const first = s.donePage(undefined, 2);
    expect(first.reports.map((r) => r.title)).toEqual(['t4', 't3']);
    expect(first.more).toBe(true);
    const next = s.donePage(first.reports[1]!.doneAt, 3);
    expect(next.reports.map((r) => r.title)).toEqual(['t2', 't1', 't0']);
    expect(next.more).toBe(false);
  });

  it('refuses empty, over-long and multi-line input', () => {
    const s = make();
    expect(() => s.add({ chatId: 'c1', title: ' ', body: 'x' })).toThrow(/title is required/);
    expect(() => s.add({ chatId: 'c1', title: 'x'.repeat(121), body: 'x' })).toThrow(/over 120/);
    expect(() => s.add({ chatId: 'c1', title: 'a\nb', body: 'x' })).toThrow(/one line/);
    expect(() => s.add({ chatId: 'c1', title: 't', body: '' })).toThrow(/body is required/);
    expect(() => s.add({ chatId: 'c1', title: 't', body: 'x'.repeat(8001) })).toThrow(/over 8000/);
  });

  it('says which file it could not read, and loads the rest', () => {
    make().add({ chatId: 'c1', title: 'Good', body: 'x' });
    writeFileSync(join(dir, 'broken.json'), '{not json');
    const s = make();
    expect(s.open().map((r) => r.title)).toEqual(['Good']);
    expect(s.state().loadError).toMatch(/broken\.json/);
    expect(readFileSync(join(dir, 'broken.json'), 'utf8')).toBe('{not json');
  });

  it('tells listeners after every change', () => {
    const s = make();
    let calls = 0;
    s.onChange(() => calls++);
    const r = s.add({ chatId: 'c1', title: 't', body: 'b' });
    s.done(r.id);
    s.done(r.id);
    expect(calls).toBe(2);
  });
});

describe('report routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-report-routes-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function makeApp() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink });
    await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/tmp/chat' });
    registry.upsertSurface({
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
      issuedAt: 1,
    });
    const bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-test',
      surfaceKind: 'web',
      label: 'test',
    });
    const headers = { authorization: `Bearer ${bearer}` };
    const post = (url: string, payload: Record<string, unknown> = {}) =>
      built.app.inject({ method: 'POST', url, headers, payload });
    const get = (url: string) => built.app.inject({ method: 'GET', url, headers });
    return { built, hostLink, post, get };
  }

  it('keeps the agent report and lists it as open', async () => {
    const { post, get } = await makeApp();
    const r = await post('/api/reports/agent', { chatId: 'c1', title: 'T', body: '- a' });
    expect(r.statusCode).toBe(200);
    const id = JSON.parse(r.body).id as string;
    const list = JSON.parse((await get('/api/reports')).body);
    expect(list.reports.map((x: { id: string }) => x.id)).toEqual([id]);
    expect(JSON.parse((await get(`/api/reports/${id}`)).body).title).toBe('T');
  });

  it('refuses an unknown chat and a missing title, loudly', async () => {
    const { post } = await makeApp();
    const unknown = await post('/api/reports/agent', { chatId: 'nope', title: 'T', body: 'b' });
    expect(unknown.statusCode).toBe(404);
    const noTitle = await post('/api/reports/agent', { chatId: 'c1', body: 'b' });
    expect(noTitle.statusCode).toBe(400);
    expect(JSON.parse(noTitle.body).error).toMatch(/title/);
  });

  it('Done tells the host the chat has no open report left', async () => {
    const { post, hostLink, get } = await makeApp();
    const a = JSON.parse(
      (await post('/api/reports/agent', { chatId: 'c1', title: 'A', body: 'b' })).body,
    ).id;
    const b = JSON.parse(
      (await post('/api/reports/agent', { chatId: 'c1', title: 'B', body: 'b' })).body,
    ).id;
    const seen = () =>
      hostLink.sent.filter((s) => s.event.type === 'chat.report_seen_request').length;
    expect((await post(`/api/reports/${a}/done`)).statusCode).toBe(200);
    expect(seen()).toBe(0);
    await post(`/api/reports/${b}/done`);
    expect(seen()).toBe(1);
    const done = JSON.parse((await get('/api/reports?done=true&limit=1')).body);
    expect(done.reports.map((x: { id: string }) => x.id)).toEqual([b]);
    expect(done.more).toBe(true);
  });

  it("Triage's handling marks the chat's reports done in one call", async () => {
    const { post, hostLink, get } = await makeApp();
    await post('/api/reports/agent', { chatId: 'c1', title: 'A', body: 'b' });
    const r = await post('/api/reports/done', { chatId: 'c1' });
    expect(JSON.parse(r.body).done).toHaveLength(1);
    expect(JSON.parse((await get('/api/reports')).body).reports).toEqual([]);
    expect(hostLink.sent.at(-1)?.event).toEqual({ type: 'chat.report_seen_request', chatId: 'c1' });
  });

  it('refuses a bad page size and an unknown report', async () => {
    const { post, get } = await makeApp();
    expect((await get('/api/reports?done=true&limit=0')).statusCode).toBe(400);
    expect((await post('/api/reports/nope/done')).statusCode).toBe(404);
  });

  it('a host may call only the agent route', () => {
    expect(admitsHost(ROUTES['POST /api/reports/agent'])).toBe(true);
    expect(admitsHost(ROUTES['GET /api/reports'])).toBe(false);
    expect(admitsHost(ROUTES['POST /api/reports/:id/done'])).toBe(false);
  });
});
