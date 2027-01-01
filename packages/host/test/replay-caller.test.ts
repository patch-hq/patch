// The caller the host uses to run a request a person allowed after its call had gone (spec/10 § Asking a person):
// made in memory for one run, good for one request, and not reachable from the socket.

import { request } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildControl } from '../src/control/app.js';
import { Replays } from '../src/control/caller.js';
import { testControlDeps } from './helpers/controlDeps.js';

let app: FastifyInstance | undefined;
afterEach(async () => app?.close());

async function build() {
  const replays = new Replays();
  const a = (app = await buildControl(testControlDeps({ replays })));
  return { app: a, replays };
}

const asChat = { kind: 'chat', chatId: 'chat-1', approvalId: 'ap-1' } as const;
const status = (res: { statusCode: number }) => res.statusCode;

describe('the caller that runs what a person allowed', () => {
  it('is accepted on a request made inside this process, once', async () => {
    const { app, replays } = await build();
    const bearer = replays.mint(asChat);
    const headers = { authorization: `Bearer ${bearer}` };
    // Past authentication: the route it reaches answers, not the door.
    expect(status(await app.inject({ method: 'GET', url: '/healthz', headers }))).toBe(200);
    const first = await app.inject({ method: 'GET', url: '/chats/chat-1/hosts-nothing', headers });
    expect(first.statusCode).not.toBe(401);
    const again = await app.inject({ method: 'GET', url: '/chats/chat-1/hosts-nothing', headers });
    expect(again.statusCode).toBe(401);
  });

  it('is refused over the socket, with the right bearer, and is not spent by trying', async () => {
    const { app, replays } = await build();
    const bearer = replays.mint(asChat);
    const socketPath = join(mkdtempSync(join(tmpdir(), 'patch-replay-')), 's.sock');
    await app.listen({ path: socketPath });
    const over = () =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            socketPath,
            path: '/chats/chat-1/hosts-nothing',
            headers: { authorization: `Bearer ${bearer}` },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
    expect(await over()).toBe(401);
    // The run that was meant to use it still can.
    const inProcess = await app.inject({
      method: 'GET',
      url: '/chats/chat-1/hosts-nothing',
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(inProcess.statusCode).not.toBe(401);
  });

  it('is refused when guessed, and when discarded', async () => {
    const { app, replays } = await build();
    expect(
      status(
        await app.inject({
          method: 'GET',
          url: '/chats/chat-1/hosts-nothing',
          headers: { authorization: 'Bearer replay.guess' },
        }),
      ),
    ).toBe(401);
    const bearer = replays.mint(asChat);
    replays.discard(bearer);
    expect(
      status(
        await app.inject({
          method: 'GET',
          url: '/chats/chat-1/hosts-nothing',
          headers: { authorization: `Bearer ${bearer}` },
        }),
      ),
    ).toBe(401);
  });
});
