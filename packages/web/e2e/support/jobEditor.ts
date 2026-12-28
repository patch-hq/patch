// The network the job editor talks to, for specs: the jobs list is the one
// source of a job (the editor reads no other endpoint), plus the folder
// registry, skills and models behind the pickers. Writes are recorded.

import type { Page, Route } from '@playwright/test';

export const FOLDER = '/home/tom/projects/bus';

export interface Writes {
  /** Bodies of PATCH /api/jobs/:id, in order. */
  patches: Array<Record<string, unknown>>;
  /** Bodies of POST /api/jobs, in order. */
  creates: Array<Record<string, unknown>>;
  /** Bodies of POST /api/jobs/:id/run. */
  runs: Array<Record<string, unknown>>;
  /** Bodies of PATCH /api/addresses/:id, in order, with the id. */
  addressPatches: Array<{ id: string; body: Record<string, unknown> }>;
}

interface Options {
  jobs?: Array<Record<string, unknown>>;
  /** The account's webhook addresses, as GET /api/addresses lists them. */
  addresses?: Array<Record<string, unknown>>;
  hosts?: Array<{ hostId: string; roots: string[]; recent: string[] }>;
  skills?: { skills: string[]; paths?: Record<string, string> };
  /** The last request the webhook endpoint reports, by job id. */
  last?: Record<string, unknown>;
  models?: (hostId: string) => Array<{ id: string; label: string }>;
  /** The host cannot be asked: `/api/models` answers this error instead of a list. */
  modelsError?: { status: number; error: string };
}

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

export async function stubEditor(page: Page, opts: Options = {}): Promise<Writes> {
  const jobs = structuredClone(opts.jobs ?? []);
  const writes: Writes = { patches: [], creates: [], runs: [], addressPatches: [] };
  await page.route('**/api/folders**', (r) =>
    r.fulfill(json({ hosts: opts.hosts ?? [{ hostId: 'd1', roots: [FOLDER], recent: [] }] })),
  );
  // Newest route first: a folder listing for the picker, an empty directory.
  await page.route('**/api/folders/browse**', (r) => {
    const dir = new URL(r.request().url()).searchParams.get('dir');
    return r.fulfill(json({ hostId: 'd1', dir, parent: null, entries: [] }));
  });
  await page.route('**/api/skills**', (r) => r.fulfill(json(opts.skills ?? { skills: [] })));
  await page.route('**/api/models**', (r) => {
    if (opts.modelsError) {
      return r.fulfill(json({ error: opts.modelsError.error }, opts.modelsError.status));
    }
    const hostId = new URL(r.request().url()).searchParams.get('hostId') ?? '';
    return r.fulfill(json({ models: opts.models?.(hostId) ?? [] }));
  });
  const addresses = structuredClone(opts.addresses ?? []);
  await page.route('**/api/addresses**', (route: Route) => {
    const req = route.request();
    if (req.method() === 'PATCH') {
      const id = decodeURIComponent(req.url().split('/').pop() ?? '');
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>;
      writes.addressPatches.push({ id, body });
      const saved = addresses.find((a) => a['id'] === id);
      return route.fulfill(json(saved ?? {}));
    }
    return route.fulfill(json({ addresses }));
  });
  // Playwright tries routes newest first, so the broad list route goes first.
  await page.route('**/api/jobs**', (r) => r.fulfill(json({ jobs })));
  await page.route(/\/api\/jobs\/[^/]+$/, (route: Route) => {
    const req = route.request();
    const id = req.url().split('/').pop();
    const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>;
    if (req.method() === 'PATCH') {
      writes.patches.push(body);
      const saved = jobs.find((j) => j['id'] === id);
      if (saved) Object.assign(saved, body);
      return route.fulfill(json(saved ?? {}));
    }
    const found = jobs.find((j) => j['id'] === id);
    return found ? route.fulfill(json(found)) : route.fulfill(json({ error: 'not found' }, 404));
  });
  await page.route(/\/api\/jobs\/[^/]+\/run$/, (route) => {
    writes.runs.push(JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>);
    return route.fulfill(json({ status: 'sent', fireId: 'f1' }));
  });
  await page.route(/\/api\/jobs$/, (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fulfill(json({ jobs }));
    const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>;
    writes.creates.push(body);
    const created = { id: 'j_created', createdAt: 1, updatedAt: 1, filter: null, ...body };
    jobs.push(created);
    return route.fulfill(json(created, 201));
  });
  await page.route(/\/api\/jobs\/[^/]+\/webhooks/, (route) =>
    route.fulfill(json({ webhooks: [], last: opts.last ?? {} })),
  );
  return writes;
}

export const editJob = (id: string): string =>
  `/app/dev-harness.html?route=/jobs/${id}&models=route`;
export const NEW_JOB = '/app/dev-harness.html?route=/jobs/new&models=route';

export function cronJob(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'j_cron',
    name: 'Culture week',
    enabled: true,
    trigger: { type: 'cron', expression: '0 7 * * 1', timezone: 'Europe/London' },
    filter: null,
    action: {
      type: 'continue',
      hostId: 'd1',
      folder: FOLDER,
      skill: 'culture-week',
      prompt: 'Write the brief.',
    },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}
