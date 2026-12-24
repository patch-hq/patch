import type { FastifyInstance } from 'fastify';

/** Where this server answers on this machine, for the browser it draws pictures with. */
export function localOrigin(app: FastifyInstance): string {
  const at = app.server.address();
  if (at === null || typeof at === 'string') {
    throw new Error('the server is not listening on a port, so nothing can be drawn');
  }
  const host =
    at.family === 'IPv6'
      ? `[${at.address === '::' ? '::1' : at.address}]`
      : at.address === '0.0.0.0'
        ? '127.0.0.1'
        : at.address;
  return `${app.initialConfig.https ? 'https' : 'http'}://${host}:${at.port}`;
}
