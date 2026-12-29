// Settings → Computer use: GET /api/browser-use reads each online host's
// status; POST /api/browser-use/:hostId/stop tells one to stop; the screen-mode
// and open-permission routes change Screen control on a host that has it.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintDaemonKey, mintSurfaceCredential } from '@patch/auth';
import type {
  PatchBrowserUseRequestEvent,
  PatchScreenControlRequestEvent,
  WireEvent,
} from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-browser-use-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const user = generateUserKeypair(() => new Uint8Array(32).fill(78));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({ surfaceId: 'srf-a', surfaceKind: 'web', label: 'web', issuedAt: 1 });
  registry.setDaemonKey({
    hostId: 'host-a',
    publicKey: user.publicKey,
    issuedAt: Math.floor(Date.now() / 1000),
  });
  const hostKey = await mintDaemonKey({
    userPrivateKey: user.privateKey,
    hostId: 'host-a',
    label: 'host',
  });
  const jwt = await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 'srf-a',
    surfaceKind: 'web',
    label: 'web',
  });
  const hostLink = new InProcessHostLink();
  hostLink.addOnlineHost('host-a');
  const built = await buildAll({
    logger: false as never,
    registry,
    hostLink,
    jobsWatch: false,
    gcalSubscriptions: false,
  });
  const headers = { authorization: `Bearer ${jwt}` };
  const requests = () =>
    hostLink.sent.filter(
      (s): s is { surfaceId: string; hostId?: string; event: PatchBrowserUseRequestEvent } =>
        s.event.type === 'patch.browser_use.request',
    );
  const answer = async (n: number, body: Record<string, unknown>) => {
    for (let i = 0; i < 100 && requests().length < n; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    for (const r of requests()) {
      await hostLink.emit(
        {
          type: 'patch.browser_use.response',
          requestId: r.event.requestId,
          ...body,
        } as WireEvent,
        r.hostId,
      );
    }
  };
  const screenRequests = () =>
    hostLink.sent.filter(
      (s): s is { surfaceId: string; hostId?: string; event: PatchScreenControlRequestEvent } =>
        s.event.type === 'patch.screen_control.request',
    );
  /** Answers every request of either kind not yet answered, as a host would, once `n` have been sent. */
  const answered = new Set<string>();
  const answerAll = async (n: number, body: Record<string, unknown>) => {
    const all = () => [...requests(), ...screenRequests()];
    for (let i = 0; i < 100 && all().length < n; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    for (const r of all()) {
      if (answered.has(r.event.requestId)) continue;
      answered.add(r.event.requestId);
      await hostLink.emit(
        {
          type: 'patch.browser_use.response',
          requestId: r.event.requestId,
          ...body,
        } as WireEvent,
        r.hostId,
      );
    }
  };
  const hostHeaders = { authorization: `Bearer ${hostKey}` };
  return { built, hostLink, headers, hostHeaders, requests, answer, screenRequests, answerAll };
}

const SCREEN = { platform: 'darwin', mode: 'ask', reach: 'full', active: false };

describe('Computer use API', () => {
  it('requires auth', async () => {
    const { built } = await setup();
    try {
      const res = await built.app.inject({ method: 'GET', url: '/api/browser-use' });
      expect(res.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('reports each online host’s status', async () => {
    const { built, headers, answer } = await setup();
    try {
      const pending = built.app.inject({ method: 'GET', url: '/api/browser-use', headers });
      await answer(2, { active: true, actionLabel: 'Clicking', since: 5, tabs: 1 });
      const res = await pending;
      expect(res.statusCode).toBe(200);
      const hosts = res.json().hosts as Array<{ hostId: string; active: boolean }>;
      expect(hosts.map((h) => h.hostId).sort()).toEqual(['d1', 'host-a']);
      expect(hosts.every((h) => h.active)).toBe(true);
    } finally {
      await built.app.close();
    }
  });

  it('stop sends a stop request to that host and returns its answer', async () => {
    const { built, headers, answer, requests } = await setup();
    try {
      const pending = built.app.inject({
        method: 'POST',
        url: '/api/browser-use/host-a/stop',
        headers,
      });
      await answer(1, { active: false, tabs: 0, closed: 2, lastStoppedAt: 9 });
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ hostId: 'host-a', active: false, closed: 2 });
      expect(requests()[0]!.event.action).toBe('stop');
    } finally {
      await built.app.close();
    }
  });

  it('stop on an offline host is a 409, not a silent success', async () => {
    const { built, hostLink, headers } = await setup();
    try {
      hostLink.reachable = false;
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/browser-use/nope/stop',
        headers,
      });
      expect(res.statusCode).toBe(409);
    } finally {
      await built.app.close();
    }
  });

  it('screen-mode asks a host with Screen control to change its mode and returns its answer', async () => {
    const { built, headers, answerAll, screenRequests } = await setup();
    try {
      const pending = built.app.inject({
        method: 'PUT',
        url: '/api/browser-use/host-a/screen-mode',
        headers,
        payload: { mode: 'enabled' },
      });
      // The server does not yet know whether host-a has Screen control, so it asks first.
      await answerAll(1, { active: false, tabs: 0, screen: SCREEN });
      await answerAll(2, { active: false, tabs: 0, screen: { ...SCREEN, mode: 'enabled' } });
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ hostId: 'host-a', screen: { mode: 'enabled' } });
      expect(screenRequests().map((r) => r.event)).toMatchObject([
        { action: 'set-mode', mode: 'enabled' },
      ]);
    } finally {
      await built.app.close();
    }
  });

  it('open-permission asks the host to open the system pane', async () => {
    const { built, headers, answerAll, screenRequests } = await setup();
    try {
      const pending = built.app.inject({
        method: 'POST',
        url: '/api/browser-use/host-a/open-permission',
        headers,
      });
      await answerAll(1, { active: false, tabs: 0, screen: SCREEN });
      await answerAll(2, { active: false, tabs: 0, screen: SCREEN });
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(screenRequests().map((r) => r.event.action)).toEqual(['open-permission']);
    } finally {
      await built.app.close();
    }
  });

  it('never sends a screen request to a host that has not reported Screen control', async () => {
    const { built, headers, answerAll, screenRequests } = await setup();
    try {
      const pending = built.app.inject({
        method: 'PUT',
        url: '/api/browser-use/host-a/screen-mode',
        headers,
        payload: { mode: 'enabled' },
      });
      await answerAll(1, { active: false, tabs: 0 });
      const res = await pending;
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'no_screen_control' });
      expect(screenRequests()).toEqual([]);
    } finally {
      await built.app.close();
    }
  });

  it('refuses a mode that does not exist, and an offline host', async () => {
    const { built, hostLink, headers, screenRequests } = await setup();
    try {
      hostLink.reachable = false;
      const bad = await built.app.inject({
        method: 'PUT',
        url: '/api/browser-use/host-a/screen-mode',
        headers,
        payload: { mode: 'sometimes' },
      });
      expect(bad.statusCode).toBe(400);
      const offline = await built.app.inject({
        method: 'PUT',
        url: '/api/browser-use/nope/screen-mode',
        headers,
        payload: { mode: 'enabled' },
      });
      expect(offline.statusCode).toBe(409);
      expect(offline.json()).toMatchObject({ error: 'host_offline' });
      expect(screenRequests()).toEqual([]);
    } finally {
      await built.app.close();
    }
  });

  it("a host's own key cannot change Screen control on any host", async () => {
    const { built, hostLink, hostHeaders, screenRequests } = await setup();
    try {
      hostLink.reachable = false;
      // The key is a working host credential: it reads the status, and stops any host's browser.
      const status = await built.app.inject({
        method: 'GET',
        url: '/api/browser-use',
        headers: hostHeaders,
      });
      expect(status.statusCode).toBe(200);
      const stop = await built.app.inject({
        method: 'POST',
        url: '/api/browser-use/nope/stop',
        headers: hostHeaders,
      });
      expect(stop.statusCode).not.toBe(403);
      for (const url of [
        '/api/browser-use/host-a/screen-mode',
        '/api/browser-use/d1/screen-mode',
      ]) {
        const res = await built.app.inject({
          method: 'PUT',
          url,
          headers: hostHeaders,
          payload: { mode: 'enabled' },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toMatchObject({ error: 'needs_person' });
      }
      const open = await built.app.inject({
        method: 'POST',
        url: '/api/browser-use/host-a/open-permission',
        headers: hostHeaders,
      });
      expect(open.statusCode).toBe(403);
      expect(screenRequests()).toEqual([]);
    } finally {
      await built.app.close();
    }
  });
});
