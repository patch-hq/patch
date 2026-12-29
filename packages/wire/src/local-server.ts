// Node only: how a program on the server's own machine reaches that server (spec/10 § Local
// credentials). A port on 127.0.0.1 is anybody's while the server is down, so whatever hands the
// server a secret or a sign-in uses the socket in its data folder, which only its user can make or open.

import { request } from 'node:http';
import { join } from 'node:path';

/** The socket's name in the data folder. */
export const LOCAL_SOCKET = 'local.sock';

export const localSocketPath = (dataDir: string): string => join(dataDir, LOCAL_SOCKET);

/** One JSON call to the server on `dataDir`: a POST of `body`, or a GET without one. */
export function askLocalServer<T>(
  dataDir: string,
  path: string,
  { body, headers }: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: T }> {
  const socketPath = localSocketPath(dataDir);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        timeout: 30_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) as T });
          } catch {
            reject(new Error(`the server answered ${res.statusCode}: ${text.slice(0, 200)}`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('no answer in 30 seconds')));
    req.on('error', (err) =>
      reject(
        new Error(
          `no Patch server is answering on ${socketPath} (${err.message}). Start it, or restart one that is older than this command.`,
        ),
      ),
    );
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
