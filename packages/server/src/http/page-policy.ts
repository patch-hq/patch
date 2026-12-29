import type { FastifyInstance } from 'fastify';

/** A page of words: it runs nothing, loads nothing, sends no form and sits in no frame. */
export const PLAIN_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * Every HTML page this server answers with is on the app's origin, where script could read the app's
 * credential. One that needs more than words states its own policy; any other gets this.
 *
 * Not `async`: Fastify would then send after the handler is done, and a payload it refuses would
 * leave the request unanswered instead of answering 500.
 */
export function registerPagePolicy(app: FastifyInstance): void {
  app.addHook('onSend', (_req, reply, _payload, done) => {
    const isPage = /^text\/html\b/i.test(String(reply.getHeader('content-type')));
    // Helmet, which gives the app its policy, writes to the raw response.
    const has = (name: string): boolean => reply.hasHeader(name) || reply.raw.hasHeader(name);
    if (isPage && !has('content-security-policy')) {
      reply.header('content-security-policy', PLAIN_PAGE_CSP);
    }
    done();
  });
}
