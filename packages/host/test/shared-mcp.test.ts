import { describe, it, expect, afterEach, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SharedMcpPool } from '../src/sharedMcp.js';
import { buildSdkEnv } from '../src/providers/claude/env.js';
import { type SdkRunOptions } from '../src/sdkBackend.js';
import { codexMcpServers } from '../src/codexBackend.js';

const fixture = fileURLToPath(new URL('./fixtures/echo-mcp-server.mjs', import.meta.url));
const spec = { name: 'echo', command: process.execPath, args: [fixture], env: {} };

async function connect(url: string): Promise<Client> {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url)));
  return c;
}

async function pid(c: Client): Promise<string> {
  const r = (await c.callTool({ name: 'pid', arguments: {} })) as {
    content: { text: string }[];
  };
  return r.content[0]!.text;
}

let pool: SharedMcpPool | undefined;
afterEach(async () => {
  await pool?.close();
  pool = undefined;
});

describe('SharedMcpPool', () => {
  it('serves many chats from one child process', async () => {
    pool = new SharedMcpPool({ log: () => undefined });
    await pool.listen();
    const url = pool.urlFor(spec);
    expect(pool.runningCount()).toBe(0); // nothing starts until a chat connects
    const a = await connect(url);
    const b = await connect(pool.urlFor(spec));
    expect((await a.listTools()).tools.map((t) => t.name)).toEqual(['pid']);
    const pa = await pid(a);
    const pb = await pid(b);
    expect(pa).toBe(pb);
    expect(pa).not.toBe(String(process.pid));
    expect(pool.runningCount()).toBe(1);
    await a.close();
    await b.close();
  });

  it('runs a server with different env as a separate child', async () => {
    pool = new SharedMcpPool({ log: () => undefined });
    await pool.listen();
    const a = await connect(pool.urlFor(spec));
    const b = await connect(pool.urlFor({ ...spec, env: { X: '1' } }));
    expect(await pid(a)).not.toBe(await pid(b));
    expect(pool.runningCount()).toBe(2);
    await a.close();
    await b.close();
  });

  it('fails loudly when the child cannot start', async () => {
    pool = new SharedMcpPool({ log: () => undefined });
    await pool.listen();
    const bad = { name: 'bad', command: '/nonexistent/mcp', args: [], env: {} };
    await expect(connect(pool.urlFor(bad))).rejects.toThrow();
    expect(pool.runningCount()).toBe(0);
  });

  it('restarts the child after it has gone idle', async () => {
    pool = new SharedMcpPool({ idleMs: 0, log: () => undefined });
    await pool.listen();
    const a = await connect(pool.urlFor(spec));
    const first = await pid(a);
    // The server counts a request in flight until its response socket closes,
    // which can land just after the client has the reply; the periodic sweep
    // retries, so the test does too.
    const p = pool;
    await vi.waitFor(
      async () => {
        await (p as unknown as { reap(): Promise<void> }).reap();
        expect(p.runningCount()).toBe(0);
      },
      { timeout: 5_000, interval: 25 },
    );
    expect(await pid(a)).not.toBe(first);
    await a.close();
  });

  it('refuses a request without the pool token', async () => {
    pool = new SharedMcpPool({ log: () => undefined });
    await pool.listen();
    const url = pool.urlFor(spec).replace(/\/mcp\/[0-9a-f]+\//, '/mcp/deadbeef/');
    const res = await fetch(url, { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });
});

describe('a server that does not start', () => {
  // Records each start, then never answers: like a sign-in bridge waiting on a browser.
  const silent = (out: string) => ({
    name: 'silent',
    command: process.execPath,
    args: [
      '-e',
      "require('fs').appendFileSync(process.env.OUT, process.pid + '\\n'); setInterval(() => {}, 1e6)",
    ],
    env: { OUT: out },
  });
  const starts = (out: string): number[] =>
    readFileSync(out, 'utf8').trim().split('\n').map(Number);
  const alive = (p: number): boolean => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('is started once for every folder and chat asking, stopped, and not retried until due', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-mcp-'));
    const out = join(dir, 'starts');
    const stateFile = join(dir, 'shared-mcp.json');
    const onFailed = vi.fn();
    const opts = {
      stateFile,
      startTimeoutMs: 2_000,
      retryMs: 60_000,
      onFailed,
      log: () => undefined,
    };
    try {
      pool = new SharedMcpPool(opts);
      await pool.listen();
      // Asked at once, as chats in several folders do when the host starts.
      await Promise.all([
        expect(connect(pool.urlFor(silent(out), dir))).rejects.toThrow(),
        expect(connect(pool.urlFor(silent(out), tmpdir()))).rejects.toThrow(),
      ]);
      await expect(connect(pool.urlFor(silent(out), dir))).rejects.toThrow();
      expect(starts(out)).toHaveLength(1);
      await vi.waitFor(() => expect(alive(starts(out)[0]!)).toBe(false), { timeout: 5_000 });
      expect(onFailed).toHaveBeenCalledOnce();

      // A restart (a self-update) does not start it again either.
      const url = pool.urlFor(silent(out), dir);
      await pool.close();
      pool = new SharedMcpPool(opts);
      await pool.listen();
      await expect(connect(url)).rejects.toThrow();
      expect(starts(out)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it(
    'is tried again once its wait is over, and waits twice as long after failing again',
    { timeout: 20_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shared-mcp-'));
      const out = join(dir, 'starts');
      const onFailed = vi.fn();
      try {
        pool = new SharedMcpPool({
          startTimeoutMs: 2_000,
          retryMs: 2_500,
          onFailed,
          log: () => undefined,
        });
        await pool.listen();
        const url = pool.urlFor(silent(out));
        await expect(connect(url)).rejects.toThrow();
        await new Promise((r) => setTimeout(r, 2_600));
        await expect(connect(url)).rejects.toThrow();
        expect(starts(out)).toHaveLength(2);
        await new Promise((r) => setTimeout(r, 2_600));
        await expect(connect(url)).rejects.toThrow('not tried again until');
        expect(starts(out)).toHaveLength(2);
        expect(onFailed).toHaveBeenCalledOnce();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('a host restart', () => {
  it('leaves a chat connected: same URL, no new session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-mcp-'));
    const stateFile = join(dir, 'shared-mcp.json');
    try {
      pool = new SharedMcpPool({ stateFile, log: () => undefined });
      await pool.listen();
      const url = pool.urlFor(spec);
      const chat = await connect(url);
      expect(await pid(chat)).toBeTruthy();
      expect(statSync(stateFile).mode & 0o777).toBe(0o600);
      await pool.close();
      // A real restart takes longer than the client needs to notice its pooled socket closed.
      await new Promise((r) => setTimeout(r, 100));

      // The new host never calls urlFor: the chat only has the URL it already held.
      pool = new SharedMcpPool({ stateFile, log: () => undefined });
      await pool.listen();
      expect((await chat.listTools()).tools.map((t) => t.name)).toEqual(['pid']);
      expect(await pid(chat)).toBeTruthy();
      await chat.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says so, and starts clean, when the state file is unreadable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-mcp-'));
    const stateFile = join(dir, 'shared-mcp.json');
    writeFileSync(stateFile, '{not json');
    const log = vi.fn();
    try {
      pool = new SharedMcpPool({ stateFile, log });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('unreadable'));
      await pool.listen();
      const c = await connect(pool.urlFor(spec));
      expect(await pid(c)).toBeTruthy();
      await c.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('shared entries reach the backends', () => {
  const base = {
    oauthAccessToken: 'tok',
    mcpServer: { command: 'node', args: [], env: {} },
    extraMcpServers: [{ name: 'echo', url: 'http://127.0.0.1:1/mcp/t/i' }],
  } as unknown as SdkRunOptions;

  it('Claude gets an http server', () => {
    expect(buildSdkEnv(base).mcpServers?.['echo']).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:1/mcp/t/i',
    });
  });

  it('Codex gets a url server', () => {
    expect(codexMcpServers(base)?.['echo']).toEqual({
      url: 'http://127.0.0.1:1/mcp/t/i',
      enabled: true,
    });
  });
});
