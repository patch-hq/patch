import type { FastifyInstance } from 'fastify';

/** A page of words: it runs nothing, loads nothing, sends no form and sits in no frame. */
export const PLAIN_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * Every HTML page this server answers with is on the app's origin, where script could read the app's
 * credential. One that needs more than words states its own policy; any other gets this.
 */
export function registerPagePolicy(app: FastifyInstance): void {
  app.addHook('onSend', async (_req, reply) => {
    if (!/^text\/html\b/i.test(String(reply.getHeader('content-type')))) return;
    // Helmet, which gives the app its policy, writes to the raw response.
    if (reply.hasHeader('content-security-policy')) return;
    if (reply.raw.hasHeader('content-security-policy')) return;
    reply.header('content-security-policy', PLAIN_PAGE_CSP);
  });
}
