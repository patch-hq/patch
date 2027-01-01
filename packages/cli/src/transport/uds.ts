// UDS transport: HTTP over a Unix-domain socket. Used when running on the
// same host as the host (host machine). The bearer says who is calling: a
// chat's token inside a chat, `local.key` in a person's terminal (spec/02 §
// Control IPC). NO FALLBACKS — non-2xx responses propagate.

import { request as httpRequest } from 'node:http';

export class UdsError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = 'UdsError';
    this.status = status;
    this.body = body;
  }
}

/** Said on stderr as soon as the host says a person is being asked, so a command that hangs is not mistaken for one that is stuck. */
export const WAITING_NOTICE =
  'patch: waiting for the person to allow this. The request stays open and runs when they allow it, even if this command ends. Do not send it again.\n';

export interface UdsClientOptions {
  socketPath: string;
  bearer: string | null;
}

export class UdsClient {
  private readonly socketPath: string;
  private readonly bearer: string | null;

  constructor(opts: UdsClientOptions) {
    this.socketPath = opts.socketPath;
    this.bearer = opts.bearer;
  }

  request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const headers: Record<string, string> = {
        host: 'patch-daemon',
      };
      if (this.bearer) headers['authorization'] = `Bearer ${this.bearer}`;
      const payload = body === undefined ? undefined : JSON.stringify(body);
      // Only advertise a JSON content-type when we actually send a body.
      // Fastify rejects an empty body with content-type:application/json
      // (FST_ERR_CTP_EMPTY_JSON_BODY → 400), which broke every no-body POST
      // (jobs enable/disable, chats stop). No-body POSTs send no body and no
      // content-type at all.
      if (payload !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(payload));
      }
      const req = httpRequest(
        {
          socketPath: this.socketPath,
          method,
          path,
          headers,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown = text;
            if (text.length > 0) {
              try {
                parsed = JSON.parse(text);
              } catch {
                // keep as text
              }
            }
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              let msg = `${method} ${path} → ${status}`;
              if (
                parsed &&
                typeof parsed === 'object' &&
                parsed !== null &&
                'error' in parsed &&
                typeof (parsed as { error: unknown }).error === 'string'
              ) {
                msg = `${method} ${path} → ${status} ${(parsed as { error: string }).error}`;
              }
              reject(new UdsError(status, parsed, msg));
              return;
            }
            resolve(parsed as T);
          });
        },
      );
      // 102 Processing: the host has put the request to a person.
      req.on('information', ({ statusCode }) => {
        if (statusCode === 102) process.stderr.write(WAITING_NOTICE);
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  /**
   * Read a newline-delimited JSON stream until the daemon ends it, `signal`
   * aborts, or `onLine` returns false. Resolves when the stream is over; a
   * non-2xx answer rejects like `request`.
   */
  stream(
    path: string,
    onLine: (line: unknown) => boolean | void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const headers: Record<string, string> = { host: 'patch-daemon' };
      if (this.bearer) headers['authorization'] = `Bearer ${this.bearer}`;
      const req = httpRequest(
        { socketPath: this.socketPath, method: 'GET', path, headers },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              let parsed: unknown = text;
              try {
                parsed = JSON.parse(text);
              } catch {
                // keep as text
              }
              const err =
                parsed && typeof parsed === 'object' && 'message' in parsed
                  ? String((parsed as { message: unknown }).message)
                  : `GET ${path} → ${status}`;
              reject(new UdsError(status, parsed, err));
            });
            return;
          }
          let buf = '';
          let done = false;
          const stop = (): void => {
            if (done) return;
            done = true;
            req.destroy();
            resolve();
          };
          signal?.addEventListener('abort', stop, { once: true });
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buf += chunk;
            let i: number;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i);
              buf = buf.slice(i + 1);
              if (line === '') continue;
              if (onLine(JSON.parse(line)) === false) return stop();
            }
          });
          res.on('end', () => {
            if (done) return;
            done = true;
            resolve();
          });
          res.on('error', (e) => {
            if (!done) reject(e);
          });
        },
      );
      req.on('error', (e) => {
        if (!signal?.aborted) reject(e);
      });
      req.end();
    });
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }
  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }
  patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('PATCH', path, body);
  }
  put<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('PUT', path, body);
  }
  delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path);
  }
}
