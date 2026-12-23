import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { listenOnSocket, localSocketPath } from '../../src/localSocket.js';

/** A socket path of this test file's own, for a listener of this name. */
export const testSocketPath = (name: string): string =>
  localSocketPath(mkdtempSync(join(tmpdir(), 's-')), name);

/** Where the audio server under test listens (each test file loads its own copy of this). */
export const AUDIO_SOCKET = testSocketPath('audio');

/** A fake sidecar listening where the host's spawned one would. */
export async function socketWsServer(
  path: string,
  onConnection: (sock: WebSocket) => void,
): Promise<{ close(): Promise<void> }> {
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  wss.on('connection', onConnection);
  await listenOnSocket(http, path);
  return {
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => http.close(() => resolve()));
      }),
  };
}
