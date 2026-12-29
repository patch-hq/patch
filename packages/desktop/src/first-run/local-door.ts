// The app's own way in to the server this computer runs (spec/10 § Local credentials). The screens can only
// dial a port, and the server's own is anybody's while the server is down. So the app holds a port for as
// long as it runs, and joins each connection to the socket in the server's data folder.

import { connect, createServer, type AddressInfo } from 'node:net';
import { localSocketPath } from '@patch/wire/local-server';

export interface Door {
  origin: string;
  close(): Promise<void>;
}

export async function openDoor(dataDir: string): Promise<Door> {
  const door = createServer((page) => {
    const server = connect(localSocketPath(dataDir));
    page.on('error', () => server.destroy()).on('close', () => server.destroy());
    server.on('error', () => page.destroy()).on('close', () => page.destroy());
    page.pipe(server).pipe(page);
  });
  await new Promise<void>((resolve, reject) => {
    door.once('error', reject);
    door.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: `http://127.0.0.1:${(door.address() as AddressInfo).port}`,
    // Not waiting for the connections still open: they end with the app or the server.
    close: async () => void door.close(),
  };
}
