// Link summary REST route (spec/14 § Message links — the Summarise button).
//
// POST /api/link-summary {url} — fetches the linked page server-side (same
// SSRF-checked fetch as the link preview), then round-trips one
// `patch.link_summary.request` to the host running the Manager, which holds the
// Claude credential and runs the account's `linkSummaryPrompt` over the page
// text. NO FALLBACK: an unfetchable page is a 4xx/502, an offline Manager host
// is a 503, a timeout is a 504, and a failed model call is a 502 carrying its
// reason — never an empty summary.

import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { SharedSettings, WireEvent } from '@patch/wire';
import type { Registry } from './registry.js';
import type { HostLink } from './host-link.js';
import { extractPageMeta, extractReadableText, isBlockedHost } from './link-preview-routes.js';
import { authed } from './http/authed.js';

export interface LinkSummaryRoutesDeps {
  logger: Logger;
  registry: Registry;
  hostLink: HostLink;
  idGenerator: () => string;
  settings: () => SharedSettings;
}

const FETCH_TIMEOUT_MS = 10_000;
/** How much page text goes to the model — enough for an article, bounded for cost. */
export const LINK_SUMMARY_MAX_CHARS = 24_000;
/** Fetch + a model call. */
export const LINK_SUMMARY_TIMEOUT_MS = 60_000;

const MAX_REDIRECTS = 5;

/** Below this much body text, a page that loads a script bundle is an app shell, not a document. */
const SHELL_TEXT_CHARS = 200;

/** A redirect the summary refuses to follow; `status` is what the route answers. */
class RedirectRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * fetch() with redirects walked BY HAND, so every hop goes through the same
 * host check — `redirect: 'follow'` would let a public page 302 the server
 * into 127.0.0.1 or the cloud metadata address.
 */
async function fetchChecked(
  start: URL,
  init: { signal: AbortSignal; headers: Record<string, string> },
  logger: Logger,
): Promise<Response> {
  let target = start;
  for (let hop = 0; ; hop++) {
    const res = await fetch(target.toString(), { ...init, redirect: 'manual' });
    if (res.status < 300 || res.status > 399) return res;
    const location = res.headers.get('location');
    if (location === null) return res;
    if (hop >= MAX_REDIRECTS) {
      throw new RedirectRefused(502, 'fetch_failed', `more than ${MAX_REDIRECTS} redirects`);
    }
    let next: URL;
    try {
      next = new URL(location, target);
    } catch {
      throw new RedirectRefused(502, 'fetch_failed', 'upstream sent an unreadable Location');
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new RedirectRefused(400, 'invalid_url', 'only http/https URLs are supported');
    }
    if (isBlockedHost(next.hostname)) {
      logger.warn(
        { from: target.toString(), to: next.toString() },
        'link-summary: refused a redirect into a blocked host',
      );
      throw new RedirectRefused(400, 'blocked_host', 'this host cannot be summarised');
    }
    target = next;
  }
}

const Body = z.object({ url: z.string().min(1) }).strict();

type LinkSummaryResponse = Extract<WireEvent, { type: 'patch.link_summary.response' }>;

export function registerLinkSummaryRoutes(app: FastifyInstance, deps: LinkSummaryRoutesDeps): void {
  const pending = new Map<
    string,
    { resolve: (ev: LinkSummaryResponse) => void; timeout: NodeJS.Timeout; hostId: string }
  >();
  deps.hostLink.onEvent((event: WireEvent, from) => {
    if (event.type !== 'patch.link_summary.response') return;
    const w = pending.get(event.requestId);
    if (!w) return;
    if (event.hostId !== w.hostId || (from !== null && from !== w.hostId)) {
      deps.logger.warn(
        { requestId: event.requestId, asked: w.hostId, answered: event.hostId, from },
        'link summary: response from a host that was not asked; ignoring',
      );
      return;
    }
    pending.delete(event.requestId);
    clearTimeout(w.timeout);
    w.resolve(event);
  });

  app.post(
    '/api/link-summary',
    authed(deps.registry, async (req, reply, { surfaceId }) => {
      const parsed = Body.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_url', message: 'url is required' });
      }
      let target: URL;
      try {
        target = new URL(parsed.data.url.trim());
      } catch {
        return reply.code(400).send({ error: 'invalid_url', message: 'url is not a valid URL' });
      }
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        return reply
          .code(400)
          .send({ error: 'invalid_url', message: 'only http/https URLs are supported' });
      }
      if (isBlockedHost(target.hostname)) {
        return reply
          .code(400)
          .send({ error: 'blocked_host', message: 'this host cannot be summarised' });
      }
      const hostId = deps.registry.managerHostId();
      if (hostId === null || !deps.hostLink.isOnline(hostId)) {
        return reply.code(503).send({
          error: 'host_offline',
          message: hostId === null ? 'no host is registered' : `${hostId} is offline`,
        });
      }

      let text: string;
      let title: string | undefined;
      const controller = new AbortController();
      const fetchTimer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetchChecked(
          target,
          {
            signal: controller.signal,
            headers: { accept: 'text/html', 'user-agent': 'Patch-LinkSummary/1.0' },
          },
          deps.logger,
        );
        if (!res.ok) {
          return reply.code(502).send({ error: 'fetch_failed', message: `upstream ${res.status}` });
        }
        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
          return reply
            .code(415)
            .send({ error: 'unsupported_content_type', message: contentType || 'unknown' });
        }
        const body = await res.text();
        if (contentType.includes('text/plain')) {
          text = body.replace(/\s+/g, ' ').trim();
        } else {
          const meta = extractPageMeta(body);
          title = meta.title;
          const readable = extractReadableText(body);
          // A page that is a script bundle and a stub (Todoist, Jira, most web
          // apps, a sign-in wall) has no document to summarise: the model would
          // describe the stub ("couldn't load the required files") as if it were
          // the page. Say so instead.
          if (
            meta.description === undefined &&
            readable.length < SHELL_TEXT_CHARS &&
            /<script[^>]+\bsrc=/i.test(body)
          ) {
            return reply.code(422).send({
              error: 'needs_javascript',
              message:
                'this page is an app that needs JavaScript or a sign-in, so it has no text to summarise',
            });
          }
          // The title and description lead the text: they name the page even
          // when the body opens with a screenful of site navigation.
          text = [
            meta.title !== undefined ? `Title: ${meta.title}` : '',
            meta.description !== undefined ? `Description: ${meta.description}` : '',
            readable,
          ]
            .filter((part) => part !== '')
            .join('\n\n');
        }
      } catch (e) {
        if (e instanceof RedirectRefused) {
          return reply.code(e.status).send({ error: e.code, message: e.message });
        }
        deps.logger.warn(
          { url: target.toString(), err: (e as Error).message },
          'link-summary fetch failed',
        );
        return reply.code(502).send({ error: 'fetch_failed', message: (e as Error).message });
      } finally {
        clearTimeout(fetchTimer);
      }
      if (text === '') {
        return reply
          .code(422)
          .send({ error: 'no_text', message: 'the page has no readable text to summarise' });
      }

      const requestId = deps.idGenerator();
      const result = await new Promise<LinkSummaryResponse | 'timeout'>((resolve) => {
        const timeout = setTimeout(() => {
          pending.delete(requestId);
          resolve('timeout');
        }, LINK_SUMMARY_TIMEOUT_MS);
        pending.set(requestId, { resolve, timeout, hostId });
        deps.hostLink.sendTo(hostId, surfaceId, {
          type: 'patch.link_summary.request',
          requestId,
          hostId,
          prompt: deps.settings().linkSummaryPrompt,
          url: target.toString(),
          text: text.slice(0, LINK_SUMMARY_MAX_CHARS),
        });
      });
      if (result === 'timeout') return reply.code(504).send({ error: 'daemon_timeout' });
      if (!result.ok || result.summary === undefined) {
        return reply.code(502).send({
          error: 'summary_failed',
          message: result.error ?? 'the host returned no summary',
        });
      }
      return reply.code(200).send({
        url: target.toString(),
        ...(title !== undefined ? { title } : {}),
        summary: result.summary,
      });
    }),
  );
}
