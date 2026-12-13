import type { FastifyInstance } from 'fastify';

/**
 * The desktop app's own address (spec/05 § Desktop web bundle). Its window loads
 * the screens from disk under this origin and calls the server across origins.
 * Every call carries a bearer credential, never a cookie, so a page on any other
 * origin gains nothing from being answered: this one origin is allowed and no
 * other, and nothing is sent with credentials.
 */
export const DESKTOP_APP_ORIGIN = 'patch://app';

const METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const PREFLIGHT_MAX_AGE_SECONDS = '600';

/** Let the desktop app's page call the server, and answer its preflight. */
export function registerDesktopAppCors(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.origin !== DESKTOP_APP_ORIGIN) return;
    reply.header('access-control-allow-origin', DESKTOP_APP_ORIGIN);
    reply.header('vary', 'Origin');
    // The page reads response headers such as Content-Range and Content-Disposition.
    reply.header('access-control-expose-headers', '*');
    const asked = req.headers['access-control-request-method'];
    if (req.method !== 'OPTIONS' || asked === undefined) return;
    reply.header('access-control-allow-methods', METHODS);
    reply.header(
      'access-control-allow-headers',
      req.headers['access-control-request-headers'] ?? '',
    );
    reply.header('access-control-max-age', PREFLIGHT_MAX_AGE_SECONDS);
    return reply.code(204).send();
  });
}
