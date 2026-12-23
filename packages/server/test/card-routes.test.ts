// Glance cards REST (spec/16 § Glance cards): an app dismisses a card with its
// surface credential, and it goes from the store (and so from every screen).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { registerCallerAuthority } from '../src/caller/authority.js';
import { Registry } from '../src/registry.js';
import { ScreenService } from '../src/screens.js';
import { registerCardRoutes } from '../src/card-routes.js';

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;

describe('DELETE /api/cards/:id', () => {
  let app: FastifyInstance;
  let screens: ScreenService;
  let cardChanges: number;
  let jwt: string;
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-card-routes-'));
    const registry = Registry.load(dir);
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 's1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 's1',
      surfaceKind: 'web',
      label: 'b',
    });
    cardChanges = 0;
    screens = new ScreenService({
      timeZone: () => 'Europe/London',
      logger,
      screens: () => [],
      isOnline: () => false,
      onChanged: () => undefined,
      onCardsChanged: () => cardChanges++,
    });
    app = Fastify();
    registerCallerAuthority(app, registry);
    registerCardRoutes(app, { registry, screens });
  });
  afterEach(async () => {
    screens.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const add = (): string => {
    screens.handle({ type: 'screens.request', requestId: 'r', action: 'show_card', text: 'Bins' });
    return screens.allCards()[0]!.id;
  };

  it('dismisses a card for an authenticated surface and tells everyone', async () => {
    const id = add();
    cardChanges = 0;
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/cards/${id}`,
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(200);
    expect(screens.allCards()).toEqual([]);
    expect(cardChanges).toBe(1);
  });

  it('refuses without a credential, and a card that is not there is a 404', async () => {
    const id = add();
    expect((await app.inject({ method: 'DELETE', url: `/api/cards/${id}` })).statusCode).toBe(401);
    expect(screens.allCards()).toHaveLength(1);
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/cards/nope',
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(404);
  });
});
