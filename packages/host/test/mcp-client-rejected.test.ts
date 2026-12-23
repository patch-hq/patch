// A remote MCP server that answers 401 or 403 has refused the credential. It is
// told so once, and not asked again until the token or sign-in changes.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpMcpServerConfig } from '@patch/wire';
import {
  connectMcpClient,
  forgetMcpRejections,
  setMcpRejectionListener,
  setMcpRejectionStore,
} from '../src/mcpClient.js';
import { setMcpOAuthCredentials, setMcpTokens } from './helpers/mcpCredentials.js';

let server: Server;
let requests: number;
let status: number;
let spec: HttpMcpServerConfig;

beforeEach(async () => {
  requests = 0;
  status = 401;
  server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(status).end('no');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  spec = {
    name: 'ha',
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    enabled: true,
    voice: true,
    voiceOff: [],
  };
  setMcpTokens({ [spec.url]: 'stale' });
});

afterEach(async () => {
  setMcpTokens({});
  setMcpOAuthCredentials({});
  setMcpRejectionListener(undefined);
  forgetMcpRejections();
  await new Promise((r) => server.close(r));
});

const connect = () => connectMcpClient(spec, { timeoutMs: 5000 });

describe.each([401, 403])('a server answering %i', (code) => {
  it('is asked once, refused after that, and the user told once', async () => {
    status = code;
    const told = vi.fn();
    setMcpRejectionListener(told);
    await expect(connect()).rejects.toThrow(/refused its credentials/);
    const asked = requests;
    await expect(connect()).rejects.toThrow(/refused its credentials/);
    await expect(connect()).rejects.toMatchObject({
      settingsText: 'Refused its token. Open it and paste a new one',
    });
    expect(requests).toBe(asked);
    expect(told).toHaveBeenCalledTimes(1);
  });
});

it('asks again once the token has changed', async () => {
  await expect(connect()).rejects.toThrow(/refused/);
  const asked = requests;
  setMcpTokens({ [spec.url]: 'fresh' });
  await expect(connect()).rejects.toThrow(/refused/);
  expect(requests).toBeGreaterThan(asked);
});

it('does not treat a server error as a refusal', async () => {
  status = 500;
  const told = vi.fn();
  setMcpRejectionListener(told);
  await expect(connect()).rejects.not.toThrow(/refused its credentials/);
  const asked = requests;
  await expect(connect()).rejects.toThrow();
  expect(requests).toBeGreaterThan(asked);
  expect(told).not.toHaveBeenCalled();
});

describe('a refusal kept across a restart', () => {
  const file = () => join(mkdtempSync(join(tmpdir(), 'mcp-rej-')), 'mcp-rejections.json');

  afterEach(() => setMcpRejectionStore(undefined));

  it('is not asked again and not told again by the next run', async () => {
    const path = file();
    setMcpRejectionStore(path);
    const first = vi.fn();
    setMcpRejectionListener(first);
    await expect(connect()).rejects.toThrow(/refused/);
    const asked = requests;
    expect(first).toHaveBeenCalledTimes(1);

    // A restart: the process memory is gone, the file is not.
    setMcpRejectionStore(path);
    const second = vi.fn();
    setMcpRejectionListener(second);
    await expect(connect()).rejects.toThrow(/refused its credentials/);
    expect(requests).toBe(asked);
    expect(second).not.toHaveBeenCalled();
  });

  it('writes a fingerprint, never the credential', async () => {
    const path = file();
    setMcpRejectionStore(path);
    await expect(connect()).rejects.toThrow(/refused/);
    expect(readFileSync(path, 'utf8')).not.toContain('stale');
  });

  it('asks and tells again once the credential has changed after a restart', async () => {
    const path = file();
    setMcpRejectionStore(path);
    await expect(connect()).rejects.toThrow(/refused/);
    setMcpRejectionStore(path);
    const told = vi.fn();
    setMcpRejectionListener(told);
    setMcpTokens({ [spec.url]: 'fresh' });
    await expect(connect()).rejects.toThrow(/refused/);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('refuses to start from a file it cannot read', () => {
    const path = file();
    writeFileSync(path, '{not json');
    expect(() => setMcpRejectionStore(path)).toThrow();
  });
});
