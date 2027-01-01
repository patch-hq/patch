// One holder per computer, across every clone and worktree. The lock is a listening port, so
// the system frees it however its holder ends, and whoever is waiting sees the connection close.
import { once } from 'node:events';
import { connect, createServer } from 'node:net';

/**
 * Wait until this process is the only one holding `port`, run `fn`, then let the next one in.
 *
 * @template T
 * @param {{ port: number, holder: string, signal?: AbortSignal, onWait?: (holder: string) => void }} lock
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withMachineLock({ port, holder, signal, onWait = () => {} }, fn) {
  const waiting = new Set();
  const server = createServer((socket) => {
    waiting.add(socket);
    socket.on('error', () => {}).on('close', () => waiting.delete(socket));
    socket.write(holder);
  });
  while (!(await listen(server, port))) await released(port, signal, onWait);
  try {
    signal?.throwIfAborted();
    return await fn();
  } finally {
    const closed = once(server, 'close');
    server.close();
    for (const socket of waiting) socket.destroy();
    await closed;
  }
}

async function listen(server, port) {
  server.listen({ port, host: '127.0.0.1', exclusive: true });
  try {
    await once(server, 'listening');
    return true;
  } catch (err) {
    if (err.code === 'EADDRINUSE') return false;
    throw err;
  }
}

async function released(port, signal, onWait) {
  const socket = connect({ port, host: '127.0.0.1', signal });
  socket.on('error', () => {}).on('data', (holder) => onWait(String(holder)));
  await new Promise((done) => socket.once('close', done));
  signal?.throwIfAborted();
}
