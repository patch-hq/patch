// spec/02 § Model catalogue — one host-owned catalogue over every backend,
// answered from each backend's last good list and asked again hourly or when
// its accounts change. NO FALLBACK: a backend that cannot answer is an error
// against it, never an invented list.

import { describe, it, expect, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import {
  ModelCatalog,
  ModelSourceError,
  MODELS_TTL_MS,
  type ModelSource,
} from '../src/modelCatalog.js';
import { claudeModelSource } from '../src/claudeModels.js';
import { hostModelSources } from '../src/hostModelSources.js';
import type { RunOnAccountWithCredit } from '../src/accounts/oneShots.js';
import type { OAuthCheckResult } from '../src/hostOptions.js';
import { handleModelsRequest } from '../src/link/surfaceRequests.js';

const silentLogger = {
  warn: () => {},
  info: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Parameters<typeof handleModelsRequest>[3];

const OK_BODY = {
  data: [
    {
      type: 'model',
      id: 'claude-haiku-4-5',
      display_name: 'Claude Haiku 4.5',
      created_at: '2025-10-01T00:00:00Z',
    },
    {
      type: 'model',
      id: 'claude-opus-5',
      display_name: 'Claude Opus 5',
      created_at: '2026-06-24T00:00:00Z',
    },
    {
      type: 'model',
      id: 'claude-sonnet-5',
      display_name: 'Claude Sonnet 5',
      created_at: '2026-02-01T00:00:00Z',
    },
  ],
  has_more: false,
};

function okFetch(body: unknown = OK_BODY) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })) as unknown as typeof fetch;
}

/**
 * Stand-in for the host's real `runOnAccountWithCredit`, which walks every
 * stored account. These tests are about the generator's own behaviour given a
 * credential, so this wraps a single resolver: no credential (or a resolver
 * that throws) yields null without running, and a failing run yields null —
 * the same two outcomes the real runner produces once it is out of accounts.
 */
const runWith =
  (oauth: () => OAuthCheckResult): RunOnAccountWithCredit =>
  async (_label, run) => {
    let resolved: OAuthCheckResult;
    try {
      resolved = oauth();
    } catch {
      return null;
    }
    if (!resolved.ok) return null;
    // Real errors propagate, exactly as the host's runner propagates
    // anything that is not an out-of-credit account.
    return await run(resolved.accessToken);
  };

const claude = (
  oauth: () => OAuthCheckResult,
  fetchImpl: typeof fetch = okFetch(),
  version = 'a',
): ModelSource =>
  claudeModelSource({
    backend: 'claude-code',
    runOnAccountWithCredit: runWith(oauth),
    version,
    fetchImpl,
  });
const signedIn = () => ({ ok: true as const, accessToken: 'tok' });

function source(
  key: string,
  load: () => Promise<{ id: string; label: string }[]>,
  version = 'v',
): ModelSource {
  return { key, backend: `b-${key}`, version, load };
}
const model = (id: string) => ({ id, label: id });

describe('claude source', () => {
  it('reads Anthropic /v1/models with the OAuth bearer and returns models newest-first', async () => {
    const fetchImpl = okFetch();
    const catalog = new ModelCatalog({ sources: () => [claude(signedIn, fetchImpl)] });

    const { models, errors } = await catalog.read();

    expect(errors).toEqual([]);
    expect(models.map((m) => m.id)).toEqual([
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-haiku-4-5',
    ]);
    expect(models[0]).toEqual({
      id: 'claude-opus-5',
      label: 'Claude Opus 5',
      backend: 'claude-code',
    });
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(String(call[0])).toContain('https://api.anthropic.com/v1/models');
    const headers = (call[1] as { headers: Record<string, string> }).headers;
    expect(headers.authorization).toBe('Bearer tok');
    expect(headers['anthropic-beta']).toContain('oauth');
    expect(headers['anthropic-version']).toBeTruthy();
  });

  it('reports a missing credential as oauth_unavailable (NO FALLBACK)', async () => {
    const catalog = new ModelCatalog({
      sources: () => [claude(() => ({ ok: false, reason: 'no credential' }))],
    });
    const { models, errors } = await catalog.read();
    expect(models).toEqual([]);
    expect(errors).toMatchObject([{ backend: 'claude-code', code: 'oauth_unavailable' }]);
  });

  it('reports a non-2xx rather than returning an invented list', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
      text: async () => 'unauthorized',
    })) as unknown as typeof fetch;
    const { errors } = await new ModelCatalog({
      sources: () => [claude(signedIn, fetchImpl)],
    }).read();
    expect(errors).toMatchObject([{ code: 'upstream', message: expect.stringMatching(/401/) }]);
  });

  it('reports an empty list from Anthropic (never a silent empty picker)', async () => {
    const fetchImpl = okFetch({ data: [], has_more: false });
    const { errors } = await new ModelCatalog({
      sources: () => [claude(signedIn, fetchImpl)],
    }).read();
    expect(errors[0]?.message).toMatch(/no models/i);
  });
});

describe('ModelCatalog', () => {
  it('answers from the cache inside the TTL', async () => {
    const load = vi.fn(async () => [model('m')]);
    let now = 0;
    const catalog = new ModelCatalog({ sources: () => [source('a', load)], now: () => now });
    await catalog.read();
    now += MODELS_TTL_MS - 1;
    await catalog.read();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('serves the cached list at once when stale and refreshes in the background', async () => {
    let list = [model('old')];
    let release!: () => void;
    let gate: Promise<void> | undefined;
    const load = vi.fn(async () => {
      await gate;
      return list;
    });
    let now = 0;
    const catalog = new ModelCatalog({ sources: () => [source('a', load)], now: () => now });
    await catalog.read();

    now += MODELS_TTL_MS;
    list = [model('new')];
    gate = new Promise<void>((r) => (release = r));
    expect((await catalog.read()).models.map((m) => m.id)).toEqual(['old']);
    release();
    await vi.waitFor(async () =>
      expect((await catalog.read()).models.map((m) => m.id)).toEqual(['new']),
    );
  });

  it('keeps the last good list and reports the error when a refresh fails', async () => {
    let fail = false;
    const load = async () => {
      if (fail) throw new Error('down');
      return [model('m')];
    };
    let now = 0;
    const catalog = new ModelCatalog({ sources: () => [source('a', load)], now: () => now });
    await catalog.read();
    fail = true;
    now += MODELS_TTL_MS;
    await catalog.read();
    let read = await catalog.read();
    await vi.waitFor(async () => {
      read = await catalog.read();
      expect(read.errors).toEqual([{ backend: 'b-a', code: 'upstream', message: 'down' }]);
    });
    expect(read.models.map((m) => m.id)).toEqual(['m']);
  });

  it('does not let a slow source hold up the others, and reports it', async () => {
    const never = () => new Promise<never>(() => {});
    const catalog = new ModelCatalog({
      sources: () => [source('slow', never), source('fast', async () => [model('f')])],
      waitMs: 20,
    });
    const { models, errors } = await catalog.read();
    expect(models.map((m) => m.id)).toEqual(['f']);
    expect(errors).toMatchObject([
      { backend: 'b-slow', message: expect.stringMatching(/in time/) },
    ]);
  });

  it('shares one refresh between concurrent reads', async () => {
    const load = vi.fn(async () => [model('m')]);
    const catalog = new ModelCatalog({ sources: () => [source('a', load)] });
    await Promise.all([catalog.read(), catalog.read(), catalog.read()]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('asks again, and waits, when the accounts behind a source changed', async () => {
    let version = 'one';
    let list = [model('m1')];
    const catalog = new ModelCatalog({ sources: () => [source('a', async () => list, version)] });
    await catalog.read();
    version = 'two';
    list = [model('m2')];
    expect((await catalog.read()).models.map((m) => m.id)).toEqual(['m2']);
  });

  it('follows the sources: a new one is read, a removed one dropped', async () => {
    let sources = [source('a', async () => [model('a')])];
    const catalog = new ModelCatalog({ sources: () => sources });
    await catalog.read();
    sources = [source('b', async () => [model('b')])];
    expect((await catalog.read()).models.map((m) => m.id)).toEqual(['b']);
  });

  it('tells the host after each real read, and not after a failed one', async () => {
    const onRefreshed = vi.fn();
    let ok = false;
    const catalog = new ModelCatalog({
      sources: () => [
        source(
          'a',
          async () => {
            if (!ok) throw new ModelSourceError('oauth_unavailable', 'no');
            return [model('m')];
          },
          ok ? 'in' : 'out',
        ),
      ],
      onRefreshed,
    });
    await catalog.read();
    expect(onRefreshed).not.toHaveBeenCalled();
    ok = true;
    await catalog.read();
    expect(onRefreshed).toHaveBeenCalledTimes(1);
  });

  it('ids() names every offered model, and throws with the reasons when there are none', async () => {
    const good = new ModelCatalog({
      sources: () => [source('a', async () => [model('x'), model('y')])],
    });
    expect([...(await good.ids())]).toEqual(['x', 'y']);
    const bad = new ModelCatalog({
      sources: () => [
        source('a', async () => {
          throw new Error('boom');
        }),
      ],
    });
    await expect(bad.ids()).rejects.toThrow('boom');
  });
});

describe('hostModelSources', () => {
  it('has a source per backend, endpoint and installed ACP agent, versioned by what they read', () => {
    const sources = hostModelSources({
      runOnAccountWithCredit: runWith(signedIn),
      claudeCredentialedIds: () => ['c1', 'c2'],
      codexAccounts: { models: async () => [], modelsVersion: () => 'x:chatgpt' },
      modelEndpoints: {
        list: () =>
          [
            { id: 'ol', api: 'openai' },
            { id: 'an', api: 'anthropic' },
          ] as never,
        models: async () => [],
        version: (e) => `v-${e.id}`,
      },
      acpRegistry: {
        installed: () => [{ id: 'g' }] as never,
        agentModels: async () => [],
        probeKey: (a) => `k-${a.id}`,
      },
    })();
    expect(sources.map((s) => [s.key, s.version])).toEqual([
      ['claude', 'c1,c2'],
      ['codex', 'x:chatgpt'],
      ['endpoint:ol', 'v-ol'],
      ['endpoint:an', 'v-an'],
      ['acp:g', 'k-g'],
    ]);
    expect(sources.map((s) => s.backend)).toEqual([
      'claude-code',
      'codex',
      'codex',
      'claude-code',
      'acp',
    ]);
  });
});

describe('patch.models.request', () => {
  const request = async (catalog: ModelCatalog) => {
    const sent: WireEvent[] = [];
    await handleModelsRequest(
      { type: 'patch.models.request', hostId: 'd1', requestId: 'm1' },
      catalog,
      (e) => sent.push(e),
      silentLogger,
      'd1',
    );
    return sent[0] as Extract<WireEvent, { type: 'patch.models.response' }>;
  };

  it('answers with the catalogue, each model naming its backend', async () => {
    const res = await request(new ModelCatalog({ sources: () => [claude(signedIn)] }));
    expect(res).toMatchObject({ hostId: 'd1', requestId: 'm1', errors: [] });
    expect(res.models.map((m) => m.id)).toContain('claude-opus-5');
    expect(res.models.every((m) => m.backend === 'claude-code')).toBe(true);
  });

  it('returns a failure against its backend beside the models that did resolve', async () => {
    const res = await request(
      new ModelCatalog({
        sources: () => [claude(() => ({ ok: false })), source('ok', async () => [model('z')])],
      }),
    );
    expect(res.models.map((m) => m.id)).toEqual(['z']);
    expect(res.errors).toMatchObject([{ backend: 'claude-code', code: 'oauth_unavailable' }]);
  });
});
