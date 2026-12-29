// The server's socket for programs on its own machine (`@patch/wire/local-server`), open beside
// wherever else it listens.

import { chmodSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { localSocketPath } from '@patch/wire/local-server';
import type { FastifyInstance } from 'fastify';

export async function listenLocally(app: FastifyInstance, dataDir: string): Promise<void> {
  const path = localSocketPath(dataDir);
  // Left by a process that was killed.
  rmSync(path, { force: true });
  const local = createServer((connection) => {
    // The same program on the port reads as this: on this machine, and nobody's proxy.
    Object.defineProperty(connection, 'remoteAddress', { value: '127.0.0.1' });
    app.server.emit('connection', connection);
  });
  await new Promise<void>((resolve, reject) => {
    local.once('error', reject);
    local.listen(path, resolve);
  });
  chmodSync(path, 0o600);
  app.server.once('close', () => local.close());
}
