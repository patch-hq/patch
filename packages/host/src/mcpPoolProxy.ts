// Stdio MCP to the shared pool's streamable HTTP, over a Unix socket. The pool keeps no session
// (`sharedMcp.ts`), so each message is one request and a host restart loses nothing.

import { request, type ClientRequest } from 'node:http';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/** The variable a forwarder is handed its server's id in: arguments can be read off a process list. */
export const POOL_ID_ENV = 'PATCH_MCP_SERVER_ID';

interface Message {
  id?: string | number;
  method?: string;
  params?: { requestId?: string | number };
}

export interface PoolProxyOptions {
  socketPath: string;
  id: string;
  input: Readable;
  output: Writable;
}

/** Forwards until the agent closes `input`; requests still open then are dropped with it. */
export async function runPoolProxy(opts: PoolProxyOptions): Promise<void> {
  const open = new Map<string | number, ClientRequest>();
  const write = (json: string): void => void opts.output.write(`${json}\n`);

  const forward = (line: string, message: Message): void => {
    const asked = message.method !== undefined ? message.id : undefined;
    // A request that fails is answered, or the agent waits on it for ever.
    const fail = (why: string): void => {
      if (asked === undefined) return;
      write(JSON.stringify({ jsonrpc: '2.0', id: asked, error: { code: -32000, message: why } }));
    };
    const req = request(
      {
        socketPath: opts.socketPath,
        path: `/mcp/${opts.id}`,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': Buffer.byteLength(line),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const stream = String(res.headers['content-type'] ?? '').startsWith('text/event-stream');
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
          if (!stream) return;
          const events = body.split(/\r?\n\r?\n/);
          body = events.pop() ?? '';
          for (const event of events) {
            const data = event
              .split(/\r?\n/)
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trimStart())
              .join('\n');
            if (data !== '') write(data);
          }
        });
        res.on('end', () => {
          if (asked !== undefined) open.delete(asked);
          if (status >= 300) fail(`the shared MCP pool answered ${status}: ${body}`);
          else if (!stream && body !== '') write(body);
        });
      },
    );
    req.on('error', (err) => {
      if (asked !== undefined && !open.delete(asked)) return; // cancelled: nobody is waiting
      fail(`could not reach the shared MCP pool: ${err.message}`);
    });
    if (asked !== undefined) open.set(asked, req);
    req.end(line);
  };

  for await (const line of createInterface({ input: opts.input })) {
    if (line.trim() === '') continue;
    const message = JSON.parse(line) as Message;
    // The pool holds no session to tell, so a cancel is the request's connection closing.
    if (message.method === 'notifications/cancelled' && message.params?.requestId !== undefined) {
      const req = open.get(message.params.requestId);
      open.delete(message.params.requestId);
      req?.destroy();
      continue;
    }
    forward(line, message);
  }
  for (const req of open.values()) req.destroy();
  open.clear();
}
