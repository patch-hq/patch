import type { FastifyReply } from 'fastify';

/** A sandboxed page has an opaque origin, so what it fetches is cross-origin; its link is what
 * lets it in, never its origin. */
export function pageCors(reply: FastifyReply): void {
  reply.header('access-control-allow-origin', '*');
  reply.header('access-control-allow-methods', 'GET, PUT, POST, OPTIONS');
  reply.header('access-control-allow-headers', 'content-type');
}
