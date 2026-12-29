// Who the network caller is (src/edge/peer.ts): a forwarding header is the
// caller's own words unless a proxy on this machine wrote the one header the
// setting names, and only this server's relay tunnel can say "relayed".

import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/http/create-server.js';
import {
  peerOf,
  RELAY_DEVICE_HEADER,
  RELAY_MARKER,
  RELAYED_TOTAL_FACTOR,
  type TrustedProxy,
} from '../src/edge/index.js';
import { loadTrustedProxy } from '../src/edge/trusted-proxy.js';
import { DeviceNetworks } from '../src/device-networks.js';

const FORGED = { 'cf-connecting-ip': '198.51.100.9', 'x-forwarded-for': '192.0.2.99' };

describe('peerOf', () => {
  it('ignores forged forwarding headers from a loopback peer when no proxy is trusted', () => {
    const peer = peerOf('127.0.0.1', FORGED, 'none');
    expect(peer).toEqual({ address: '127.0.0.1', kind: 'proxy' });
    expect(peer.here).toBeUndefined();
  });

  it('believes only the header the setting names, and only its last hop', () => {
    expect(peerOf('::1', FORGED, 'cf-connecting-ip').address).toBe('198.51.100.9');
    expect(
      peerOf(
        undefined,
        { ...FORGED, 'x-forwarded-for': '203.0.113.1, 192.0.2.7' },
        'x-forwarded-for',
      ),
    ).toEqual({ address: '192.0.2.7', kind: 'proxy' });
    // A proxy that did not write the named header names no one.
    expect(peerOf(undefined, { 'cf-connecting-ip': '198.51.100.9' }, 'x-forwarded-for')).toEqual({
      address: 'unix',
      kind: 'proxy',
    });
  });

  it('reads nothing from a peer that is not on this machine', () => {
    for (const setting of ['none', 'x-forwarded-for', 'cf-connecting-ip'] as TrustedProxy[]) {
      expect(
        peerOf('203.0.113.5', { ...FORGED, [RELAY_MARKER.name]: RELAY_MARKER.value }, setting),
      ).toEqual({ address: '203.0.113.5', kind: 'direct' });
    }
  });

  it('a relayed request with forged forwarding headers is the relay, whatever is trusted', () => {
    const headers = { ...FORGED, [RELAY_MARKER.name]: RELAY_MARKER.value };
    expect(peerOf('127.0.0.1', headers, 'cf-connecting-ip')).toEqual({
      address: 'relay',
      kind: 'relay',
    });
    expect(peerOf('127.0.0.1', headers, 'none').here).toBeUndefined();
  });

  it('a marker that is not this process’s is not the relay', () => {
    const forged = { [RELAY_MARKER.name]: 'x'.repeat(RELAY_MARKER.value.length) };
    expect(peerOf('127.0.0.1', forged, 'none')).toEqual({
      address: '127.0.0.1',
      kind: 'direct',
      here: true,
    });
  });

  it('a peer on this machine with no proxy in between is here, at whichever of its addresses', () => {
    expect(peerOf('127.0.0.1', {}, 'x-forwarded-for').here).toBe(true);
    expect(peerOf(undefined, {}, 'none').here).toBe(true);
    expect(peerOf('203.0.113.5', {}, 'none', '203.0.113.5').here).toBe(true);
    expect(peerOf('203.0.113.5', {}, 'none', '203.0.113.6').here).toBeUndefined();
    expect(peerOf('203.0.113.5', FORGED, 'none', '203.0.113.5').here).toBeUndefined();
  });

  it('a proxy on this machine that adds no forwarding header is told by the name it was asked for', () => {
    const local = (host: string, own?: string) => peerOf('127.0.0.1', { host }, 'none', own);
    for (const host of ['localhost:3970', '127.0.0.1:3970', '[::1]:3970', '127.0.0.1']) {
      expect(local(host).here, host).toBe(true);
    }
    expect(local('203.0.113.5:3970', '::ffff:203.0.113.5').here).toBe(true);
    expect(local('patch.example.com')).toEqual({ address: '127.0.0.1', kind: 'proxy' });
  });
});

describe('a relayed caller and the account’s networks', () => {
  it('is never on the same network, even as another relayed device', async () => {
    const networks = new DeviceNetworks(async () => ({ country: 'Peru' }));
    const relayed = peerOf('127.0.0.1', { [RELAY_MARKER.name]: RELAY_MARKER.value }, 'none');
    networks.seen(relayed);
    expect(await networks.judge(relayed)).toEqual({
      relation: 'unknown',
      note: 'Connected through the relay, so there is no network address to compare',
    });
  });
});

describe('the edge on a server', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function serverWith(trustedProxy?: TrustedProxy): Promise<FastifyInstance> {
    ({ app } = await createServer({
      logger: false,
      ...(trustedProxy ? { edge: { trustedProxy } } : {}),
    }));
    app.get('/who', { config: { rateLimit: { max: 2, timeWindow: '1 minute' } } }, (req) => ({
      peer: req.peer,
      marker: req.headers[RELAY_MARKER.name] ?? null,
    }));
    return app;
  }

  it('a caller cannot dodge a rate limit by naming a new address each time', async () => {
    const server = await serverWith();
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await server.inject({
        url: '/who',
        remoteAddress: '127.0.0.1',
        headers: { 'cf-connecting-ip': `198.51.100.${i}`, 'x-forwarded-for': `192.0.2.${i}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([200, 200, 429, 429]);
  });

  it('a proxied caller using up a limit leaves a program on this machine its own', async () => {
    const server = await serverWith();
    const proxied = { remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '192.0.2.1' } };
    for (let i = 0; i < 3; i++) await server.inject({ url: '/who', ...proxied });
    expect((await server.inject({ url: '/who', ...proxied })).statusCode).toBe(429);
    expect((await server.inject({ url: '/who', remoteAddress: '127.0.0.1' })).statusCode).toBe(200);
  });

  it('counts each proxied caller separately once the proxy is trusted', async () => {
    const server = await serverWith('x-forwarded-for');
    for (let i = 0; i < 4; i++) {
      const res = await server.inject({
        url: '/who',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': `192.0.2.${i}` },
      });
      expect(res.json().peer).toEqual({ address: `192.0.2.${i}`, kind: 'proxy' });
    }
  });

  it('a forged relay marker from a direct caller is ignored and does not reach a route', async () => {
    const server = await serverWith();
    const res = await server.inject({
      url: '/who',
      remoteAddress: '203.0.113.5',
      headers: { [RELAY_MARKER.name]: RELAY_MARKER.value },
    });
    expect(res.json()).toEqual({ peer: { address: '203.0.113.5', kind: 'direct' }, marker: null });
  });

  const relayed = (server: FastifyInstance, device: string): Promise<number> =>
    server
      .inject({
        url: '/who',
        remoteAddress: '127.0.0.1',
        headers: { [RELAY_MARKER.name]: RELAY_MARKER.value, [RELAY_DEVICE_HEADER]: device },
      })
      .then((res) => res.statusCode);

  it('one relayed device using up a limit leaves another its own', async () => {
    const server = await serverWith();
    const codes: number[] = [];
    // Far past the total for the relay: what a device is refused does not count towards it.
    for (let i = 0; i < 2 * RELAYED_TOTAL_FACTOR + 3; i++) codes.push(await relayed(server, 'a'));
    expect(codes.slice(0, 3)).toEqual([200, 200, 429]);
    expect(codes.slice(2).every((c) => c === 429)).toBe(true);
    expect(await relayed(server, 'b')).toBe(200);
  });

  it('a relayed stranger who keeps reconnecting uses up their own limit, and no other relayed device’s', async () => {
    const server = await serverWith();
    const codes: number[] = [];
    for (let i = 0; i < 2 * RELAYED_TOTAL_FACTOR + 1; i++)
      codes.push(await relayed(server, `id-${i}.stranger`));
    expect(codes.slice(0, 3)).toEqual([200, 200, 429]);
    // More callers than the total for a relay that does not say who is who.
    for (let i = 0; i <= 2 * RELAYED_TOTAL_FACTOR; i++)
      expect(await relayed(server, `phone-${i}.address-${i}`)).toBe(200);
    expect(codes.slice(2).every((c) => c === 429)).toBe(true);
  });

  it('behind a relay that does not say who is who, one that reconnects meets the total, and nobody outside does', async () => {
    const server = await serverWith();
    const total = 2 * RELAYED_TOTAL_FACTOR;
    for (let i = 0; i < total; i++) expect(await relayed(server, `id-${i}`)).toBe(200);
    expect(await relayed(server, 'one-more')).toBe(429);
    expect((await server.inject({ url: '/who', remoteAddress: '203.0.113.5' })).statusCode).toBe(
      200,
    );
  });

  it('relayed callers the tunnel did not name share one key, so limits still bind them', async () => {
    const server = await serverWith('cf-connecting-ip');
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await server.inject({
        url: '/who',
        remoteAddress: '127.0.0.1',
        headers: { [RELAY_MARKER.name]: RELAY_MARKER.value, 'cf-connecting-ip': `198.51.100.${i}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([200, 200, 429]);
  });
});

describe('loadTrustedProxy', () => {
  const dir = (): string => mkdtempSync(join(tmpdir(), 'patch-edge-'));

  it('takes PATCH_TRUSTED_PROXY at its word and refuses a value it does not know', () => {
    expect(loadTrustedProxy(dir(), { port: 3970 }, { PATCH_TRUSTED_PROXY: 'none' })).toEqual({
      trustedProxy: 'none',
    });
    expect(() => loadTrustedProxy(dir(), { port: 3970 }, { PATCH_TRUSTED_PROXY: 'yes' })).toThrow(
      /PATCH_TRUSTED_PROXY must be one of none, x-forwarded-for, cf-connecting-ip/,
    );
  });

  it('records x-forwarded-for once when the installer’s Caddy proxies to this server', () => {
    const data = dir();
    const caddyfile = join(dir(), 'Caddyfile');
    writeFileSync(
      caddyfile,
      'example.org {\n\tencode zstd gzip\n\treverse_proxy unix//run/patch/server.sock\n}\n',
    );
    const listen = { port: 3970, socketPath: '/run/patch/server.sock' };
    expect(loadTrustedProxy(data, listen, {}, caddyfile)).toEqual({
      trustedProxy: 'x-forwarded-for',
      adoptedFrom: caddyfile,
    });
    expect(readFileSync(join(data, 'trusted-proxy'), 'utf8').trim()).toBe('x-forwarded-for');
    expect(loadTrustedProxy(data, listen, {}, caddyfile)).toEqual({
      trustedProxy: 'x-forwarded-for',
    });
  });

  it('leaves it unset when no proxy it recognises is in front', () => {
    const caddyfile = join(dir(), 'Caddyfile');
    expect(loadTrustedProxy(dir(), { port: 3970 }, {}, caddyfile)).toEqual({});
    writeFileSync(caddyfile, 'example.org {\n\treverse_proxy 127.0.0.1:9999\n}\n');
    expect(loadTrustedProxy(dir(), { port: 3970 }, {}, caddyfile)).toEqual({});
  });
});
