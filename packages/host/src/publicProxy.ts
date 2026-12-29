// The only way out of a browser that may reach the public internet and nothing else (spec/02 § Browser —
// Restricted runs). Every request of every page goes through it, redirects and sockets included, and it connects
// to the address it checked, so a name that later points at this network gains nothing.

import { createServer, request, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { publicAddressOf } from '@patch/wire/public-fetch';

export async function startPublicProxy(): Promise<{ address: string; server: Server }> {
  const server = createServer((req, res) => {
    const refuse = (err: Error): void => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { 'content-type': 'text/plain' }).end(err.message);
    };
    const forward = async (): Promise<void> => {
      const url = new URL(req.url ?? '');
      const { method, headers } = req;
      const host = await publicAddressOf(url);
      const out = request(
        { host, port: url.port || 80, path: url.pathname + url.search, method, headers },
        (answer) => {
          res.writeHead(answer.statusCode!, answer.headers);
          answer.pipe(res);
        },
      );
      out.on('error', refuse);
      res.on('close', () => out.destroy());
      req.pipe(out);
    };
    forward().catch(refuse);
  });
  server.on('connect', (req, client: Duplex, head: Buffer) => {
    client.on('error', () => client.destroy());
    const tunnel = async (): Promise<void> => {
      const url = new URL(`https://${req.url}`);
      const out = connect(Number(url.port || 443), await publicAddressOf(url), () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        out.write(head);
        out.pipe(client).pipe(out);
      });
      out.on('error', () => client.destroy());
      client.on('close', () => out.destroy());
    };
    tunnel().catch(() => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}
