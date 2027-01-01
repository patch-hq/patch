import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { everyTimeOf, groupOf, type Use } from '@patch/wire/access';
import type { RouteDef, RouteParts, RouteResult } from '@patch/wire/control';
import type { Asking } from '../permission/asking.js';
import { spentFailure, type ApprovalGate } from '../permission/gate.js';
import { freely, type Work } from '../permission/work.js';
import { saidWords } from '../permission/words.js';
import type { ChatPermissionMode } from '../permissionMode.js';
import type { RateLimiter } from '../rate-limit.js';
import type { Run } from '../permission/kept.js';
import { callerOf } from './caller.js';
import { Refusal, parse, parseCli } from './errors.js';

/**
 * Input to a screen or a page is aimed at the picture the agent looked at. Allowed late, it is not run: the
 * picture is old by then, so the agent is told to ask again (`NOT_RUN.aimed`).
 */
export const AIMED =
  /^\/internal\/(screen\/(act|mouse|keys|type)|browser\/(click|mouse|key|type|fill_form|select|upload|interact|dialog))$/;

export interface RouteKitDeps {
  limiter: RateLimiter;
  gate: Pick<ApprovalGate, 'withApproval' | 'run'>;
  restriction: () => Pick<ChatPermissionMode, 'restrictedNow' | 'forRestrictedCaller'>;
}

type Ctx<D extends RouteDef> = RouteParts<D> & { req: FastifyRequest; reply: FastifyReply };
type Answer<D extends RouteDef> = RouteResult<D> | Promise<RouteResult<D>>;

/** Sends one request to the server with what it needs to know about who asks, again once a person has approved it. */
export type Attempt = <T>(send: (asking: Asking) => Promise<T>) => Promise<T>;

type AskingCtx<D extends RouteDef> = Ctx<D> & { attempt: Attempt };
type Prepare<D extends RouteDef> = (
  ctx: AskingCtx<D>,
) => Work<RouteResult<D>> | Promise<Work<RouteResult<D>>>;

interface ToolCall<D extends RouteDef> {
  /** What a restricted turn asks about, and any turn if it asks every time. Absent, the call as it was sent. */
  use?: Use;
  /** This call reaches nothing beyond the calling chat and the items apps tied to it, so a restricted turn makes it unasked too. */
  own?: boolean;
  run: () => Answer<D>;
}
type PrepareTool<D extends RouteDef> = (
  ctx: Ctx<D>,
  restricted: boolean,
) => ToolCall<D> | Promise<ToolCall<D>>;

const STANCE = Symbol('stance');

/**
 * What a route lets an agent do, stated by every route: `open`, `serverDecides`, `asks` or `switchedOn`. A
 * person's own terminal is held to none of them.
 */
export type Stance<D extends RouteDef> = { readonly [STANCE]: true } & (
  | { kind: 'open'; handle: (ctx: Ctx<D>) => Answer<D> }
  | { kind: 'server'; handle: (ctx: AskingCtx<D>) => Answer<D> }
  | { kind: 'asks'; prepare: Prepare<D> }
  | { kind: 'switched-on'; prepare: PrepareTool<D> }
);

/**
 * The route reads or acts on the calling chat alone, or gives the tools process what it starts from: nothing in
 * it needs a person's leave, whatever started the turn.
 */
export const open = <D extends RouteDef>(handle: (ctx: Ctx<D>) => Answer<D>): Stance<D> => ({
  [STANCE]: true,
  kind: 'open',
  handle,
});

/** The server runs the request and decides about it: whatever is sent goes through `attempt`. */
export const serverDecides = <D extends RouteDef>(
  handle: (ctx: AskingCtx<D>) => Answer<D>,
): Stance<D> => ({ [STANCE]: true, kind: 'server', handle });

/**
 * This host runs the request. `prepare` checks and resolves it once, changing nothing, and says what it needs;
 * what it returns runs when the person has allowed that. Work that turns out to be the server's to decide
 * needs nothing here and goes through `attempt`.
 */
export const asks = <D extends RouteDef>(prepare: Prepare<D>): Stance<D> => ({
  [STANCE]: true,
  kind: 'asks',
  prepare,
});

/**
 * A read of Patch, or a tool a person switched on that reaches what is around them: a screen, a timer, this
 * computer. A turn of theirs is held to that switch, and asks only about a use that asks every time or that
 * belongs to the devices or the signed-in browser, whose setting the server applies; a
 * restricted turn asks the person about every call but one that says it is the chat's `own`. `prepare` refuses
 * what cannot run before anyone is asked.
 */
export const switchedOn = <D extends RouteDef>(prepare: PrepareTool<D>): Stance<D> => ({
  [STANCE]: true,
  kind: 'switched-on',
  prepare,
});

/** Aborted when the connection goes before it was answered. */
export function goneSignal(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  reply.raw.once('close', () => {
    if (!reply.raw.writableFinished) gone.abort();
  });
  return gone.signal;
}

/** What the person has set for an agent to do with their devices and signed-in browser is the server's to apply, so it is asked. */
const followsSetting = (use: Use): boolean => ['devices', 'browser'].includes(groupOf(use));

export type RouteKit = ReturnType<typeof createRouteKit>;

/** What every control route shares: its stance, rate limiting and registration from the contract. */
export function createRouteKit({ limiter, gate, restriction }: RouteKitDeps) {
  const toolWork = async <D extends RouteDef>(
    prepare: PrepareTool<D>,
    ctx: Ctx<D>,
  ): Promise<Work<RouteResult<D>>> => {
    const caller = callerOf(ctx.req);
    const restricted = caller.kind === 'chat' && restriction().restrictedNow(caller.chatId);
    const { use, own, run } = await prepare(ctx, restricted);
    const asked =
      (restricted && !own) || (use !== undefined && (everyTimeOf(use) || followsSetting(use)));
    if (caller.kind === 'host' || !asked) return freely(run);
    const { method, url: path } = ctx.req;
    const said = saidWords(ctx.body);
    return {
      // A route with nothing of its own to ask is a way of putting something in front of a person.
      uses: [use ?? { request: 'device.show', subject: { screen: 'Patch', shows: said || path } }],
      value: { method, path, body: ctx.body },
      run,
    };
  };

  /** The request as sent, kept with its card so the host can run it if the call that sent it goes. */
  const runOf = <D extends RouteDef>(entry: D, { req }: Ctx<D>, restricted: boolean): Run => ({
    method: req.method,
    path: req.url,
    body: req.body,
    restricted,
    ...(AIMED.test(entry.path) ? { aimed: true as const } : {}),
  });

  const answer = async <D extends RouteDef>(
    entry: D,
    stance: Stance<D>,
    ctx: Ctx<D>,
  ): Promise<RouteResult<D>> => {
    if (stance.kind === 'open') return stance.handle(ctx);
    const caller = callerOf(ctx.req);
    const left = goneSignal(ctx.reply);
    // The host running what was allowed holds the approval from the start, and spends it or fails.
    const approvalId = caller.kind === 'chat' ? caller.approvalId : undefined;
    let approved = approvalId !== undefined;
    const run =
      caller.kind === 'chat'
        ? () =>
            runOf(
              entry,
              ctx,
              caller.restricted === true || restriction().restrictedNow(caller.chatId),
            )
        : undefined;
    const options = { left, run, approvalId, onAsked: () => ctx.reply.raw.writeProcessing() };
    const attempt: Attempt = (send) =>
      caller.kind === 'host'
        ? send({})
        : gate.withApproval(caller.chatId, send, {
            ...options,
            onApproved: () => (approved = true),
          });
    try {
      if (stance.kind === 'server') return await stance.handle({ ...ctx, attempt });
      const work =
        stance.kind === 'asks'
          ? await stance.prepare({ ...ctx, attempt })
          : await toolWork(stance.prepare, ctx);
      return await (caller.kind === 'host' ? work.run() : gate.run(caller.chatId, work, options));
    } catch (err) {
      // Offline, the request never left and the approval still stands for the repeat.
      const offline = err instanceof Refusal && err.code === 'link_offline';
      throw approved && !offline ? spentFailure(err) : err;
    }
  };

  const register = <D extends RouteDef>(
    app: FastifyInstance,
    entry: D,
    stance: Stance<D>,
    parseBody: typeof parse,
  ): void => {
    app.route({
      method: entry.method,
      url: entry.path,
      config: { stance: stance.kind },
      handler: async (req, reply) => {
        const ctx = {
          params: entry.params ? parseBody(entry.params, req.params) : req.params,
          query: req.query,
          body: entry.body ? parseBody(entry.body, req.body) : undefined,
          req,
          reply,
        } as Ctx<D>;
        const caller = req.controlCaller;
        return caller?.kind === 'chat' && caller.restricted
          ? restriction().forRestrictedCaller(caller.chatId, () => answer(entry, stance, ctx))
          : answer(entry, stance, ctx);
      },
    });
  };

  return {
    /**
     * Registers `entry` at its method and path. The body is parsed against the entry's schema and the params
     * against theirs (a mismatch is a 400 `invalid_input`, params first); query is typed but left as received,
     * for a handler that validates it itself.
     */
    route<D extends RouteDef>(app: FastifyInstance, entry: D, stance: Stance<D>): void {
      register(app, entry, stance, parse);
    },
    /** `route` for the CLI's routes, whose body mismatch is a 400 `bad_request` carrying the field errors. */
    cliRoute<D extends RouteDef>(app: FastifyInstance, entry: D, stance: Stance<D>): void {
      register(app, entry, stance, parseCli);
    },
    /** One slot of `key`'s window, or a 429 saying when the next frees. */
    limit(key: string): void {
      if (limiter.check(key)) return;
      const retryAfter = limiter.retryAfterSeconds(key);
      throw new Refusal(
        429,
        {
          error: 'rate_limited',
          message: `rate limit exceeded (${limiter.maxPerWindow} calls / ${limiter.windowSeconds}s); retry after ${retryAfter}s`,
        },
        {
          'Retry-After': String(retryAfter),
          'X-RateLimit-Limit': String(limiter.maxPerWindow),
          'X-RateLimit-Remaining': '0',
          'X-RateLimit-Reset': String(retryAfter),
        },
      );
    },
  };
}

const stances = new WeakMap<FastifyInstance, Map<string, string>>();

/** The stance of every route registered on a control app, by its method and pattern, for a test to walk. */
export function controlStances(app: FastifyInstance): ReadonlyMap<string, string> {
  const seen = stances.get(app);
  if (!seen) throw new Error('requireStances was not called on this app');
  return seen;
}

/** Start-up fails on a route registered without a stance. */
export function requireStances(app: FastifyInstance): void {
  const seen = new Map<string, string>();
  stances.set(app, seen);
  app.addHook('onRoute', ({ method, url, config }) => {
    const stance = (config as { stance?: string } | undefined)?.stance;
    if (stance === undefined) {
      throw new Error(`control: ${String(method)} ${url} says nothing about what an agent may do`);
    }
    for (const m of [method].flat()) seen.set(`${m} ${url}`, stance);
  });
}
