import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Daemon } from '../chatRunner.js';
import {
  BrowserNotInstalledError,
  RefNotFoundError,
  BrowserStoppedError,
  TabNotFoundError,
  type BrowserManager,
  type BrowserProfile,
  TabInHandoffError,
  AppBrowserUnavailableError,
  UserDrivingError,
  UserHandedBackError,
} from '../browser.js';
import type { BrowserService } from '../browserService.js';
import { parse, refuse, type Refusal } from './errors.js';
import type { RouteKit } from './kit.js';

export interface BrowserDeps {
  daemon: Daemon;
}

// patch_browser_* (spec/02 § Browser, spec/06 § Browser tools). `chatId` is
// baked from PATCH_CHAT_ID like watch/wake — carried through to the tab for a
// future "Browsing <site>" status row, not enforced against an existing chat
// (a browser tab isn't scoped to one chat's folder the way a watch is).
const BrowserOpenBody = z
  .object({
    chatId: z.string().min(1),
    url: z.string().min(1),
    profile: z.enum(['logged-in', 'logged-out']).optional(),
  })
  .strict();

const BrowserHandoffBody = z
  .object({
    chatId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    tabId: z.string().min(1),
    reason: z.string().min(1),
    callbackPort: z.number().int().min(1).max(65535).optional(),
    timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    share: z.boolean().optional(),
  })
  .strict();

const BrowserTabIdBody = z.object({ tabId: z.string().min(1) }).strict();

const BrowserMouseBody = z
  .object({
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    action: z.enum(['click', 'double_click', 'right_click', 'move', 'drag', 'scroll']),
    x: z.number().optional(),
    y: z.number().optional(),
    toX: z.number().optional(),
    toY: z.number().optional(),
    scrollX: z.number().optional(),
    scrollY: z.number().optional(),
  })
  .strict();

const BrowserKeyBody = z
  .object({
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    keys: z.array(z.string().min(1)).min(1),
  })
  .strict();

const BrowserClickBody = z.object({ tabId: z.string().min(1), ref: z.string().min(1) }).strict();

const BrowserTypeBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1),
    text: z.string(),
    submit: z.boolean().optional(),
  })
  .strict();

const BrowserFillFormBody = z
  .object({
    tabId: z.string().min(1),
    fields: z.array(z.object({ ref: z.string().min(1), value: z.string() })).min(1),
  })
  .strict();

const BrowserSelectBody = z
  .object({ tabId: z.string().min(1), ref: z.string().min(1), value: z.string() })
  .strict();

const BrowserUploadBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    filePaths: z.array(z.string().min(1)).min(1),
  })
  .strict();

const BrowserReadBody = z
  .object({
    tabId: z.string().min(1),
    mode: z.enum(['snapshot', 'text', 'structured', 'accessibility']).optional(),
    ref: z.string().min(1).optional(),
    maxChars: z.number().int().min(100).max(500_000).optional(),
  })
  .strict();

const BrowserScreenshotBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    fullPage: z.boolean().optional(),
  })
  .strict();

const BrowserNavigateBody = z
  .object({
    tabId: z.string().min(1),
    action: z.enum(['goto', 'back', 'forward', 'reload']),
    url: z.string().min(1).optional(),
  })
  .strict();

const BrowserWaitBody = z
  .object({
    tabId: z.string().min(1),
    text: z.string().min(1).optional(),
    textGone: z.string().min(1).optional(),
    selector: z.string().min(1).optional(),
    state: z.enum(['visible', 'hidden', 'attached', 'detached']).optional(),
    ref: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    networkIdle: z.boolean().optional(),
    ms: z.number().int().min(0).max(30_000).optional(),
    timeoutMs: z.number().int().min(100).max(120_000).optional(),
  })
  .strict();

const BrowserTarget = {
  tabId: z.string().min(1),
  ref: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
};
const BrowserInteractBody = z.discriminatedUnion('action', [
  z.object({ ...BrowserTarget, action: z.literal('hover') }).strict(),
  z.object({ ...BrowserTarget, action: z.literal('scroll_to') }).strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('drag'),
      toRef: z.string().min(1).optional(),
      toSelector: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('press'),
      keys: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('select_text'),
      text: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('copy') }).strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('paste') }).strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('clipboard_read') }).strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('clipboard_write'), text: z.string() })
    .strict(),
]);

const BrowserDialogBody = z
  .object({
    tabId: z.string().min(1),
    accept: z.boolean().optional(),
    promptText: z.string().optional(),
  })
  .strict();

const BrowserDownloadsBody = z
  .object({
    tabId: z.string().min(1).optional(),
    waitSeconds: z.number().int().min(0).max(120).optional(),
  })
  .strict();

const BrowserCookie = z.record(z.unknown());
const BrowserOrigins = z.array(
  z
    .object({
      origin: z.string().min(1),
      localStorage: z.array(z.object({ name: z.string(), value: z.string() }).strict()),
    })
    .strict(),
);
const BrowserStateBody = z.discriminatedUnion('action', [
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('get'),
      domain: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('set'),
      cookies: z.array(BrowserCookie).optional(),
      origins: BrowserOrigins.optional(),
      localStorage: z.record(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('save'),
      path: z.string().min(1),
      domain: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('load'), path: z.string().min(1) })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('clear'),
      cookies: z.boolean().optional(),
      localStorage: z.boolean().optional(),
    })
    .strict(),
]);

const BrowserEvalBody = z
  .object({
    tabId: z.string().min(1),
    expression: z.string().min(1),
    frameUrl: z.string().min(1).optional(),
  })
  .strict();

const BrowserConsoleBody = z
  .object({
    tabId: z.string().min(1),
    level: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
  })
  .strict();

const BrowserNetworkBody = z
  .object({
    tabId: z.string().min(1),
    urlContains: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
    bodyOf: z.number().int().min(1).optional(),
  })
  .strict();

const BrowserViewportBody = z
  .object({
    tabId: z.string().min(1),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    device: z.string().min(1).optional(),
    reset: z.boolean().optional(),
  })
  .strict();

/** The one error shape every `/internal/browser/*` route maps the same way. */
function browserFailure(err: unknown): Refusal {
  if (err instanceof BrowserNotInstalledError || err instanceof AppBrowserUnavailableError) {
    return refuse(503, err.code, err);
  }
  if (err instanceof TabNotFoundError || err instanceof RefNotFoundError) {
    return refuse(404, err.code, err);
  }
  if (
    err instanceof TabInHandoffError ||
    err instanceof UserDrivingError ||
    err instanceof UserHandedBackError ||
    err instanceof BrowserStoppedError
  ) {
    return refuse(409, err.code, err);
  }
  return refuse(400, 'browser_error', err);
}

export function registerBrowser(app: FastifyInstance, _kit: RouteKit, deps: BrowserDeps): void {
  const { daemon } = deps;
  // --- Browser (spec/02 § Browser, spec/06 § Browser tools) -----------------

  // The agent browser (spec/06 § Browser tools): one JSON in, one JSON out.
  const browserRoute = <S extends z.ZodTypeAny>(
    name: string,
    schema: S,
    run: (body: z.infer<S>) => Promise<unknown> | unknown,
  ): void => {
    app.post(`/internal/browser/${name}`, async (req) => {
      const input = parse(schema, req.body);
      try {
        const result = await run(input);
        return { ok: true, ...(result && typeof result === 'object' ? result : {}) };
      } catch (err) {
        throw browserFailure(err);
      }
    });
  };
  const browser = (): BrowserService => daemon.browser;
  const manager = (): BrowserManager => browser().manager;

  browserRoute('open', BrowserOpenBody, ({ chatId, url, profile }) =>
    manager().open({ url, ...(profile ? { profile: profile as BrowserProfile } : {}), chatId }),
  );
  browserRoute('read', BrowserReadBody, ({ tabId, ...readOpts }) =>
    manager().read(tabId, readOpts),
  );
  browserRoute('click', BrowserClickBody, (b) => manager().click(b.tabId, b.ref));

  // patch_browser_handoff — blocks until the user finishes with the tab.
  app.post('/internal/browser/handoff', async (req, reply) => {
    const input = parse(BrowserHandoffBody, req.body);
    const { timeoutSeconds, share, ...rest } = input;
    try {
      if (share === true) {
        if (rest.callbackPort !== undefined || timeoutSeconds !== undefined) {
          return reply.code(400).send({
            error: 'invalid_input',
            message: 'share cannot be combined with callbackPort or timeoutSeconds',
          });
        }
        const { branchId: _branch, ...sharing } = rest;
        const shared = await browser().handoff.share(sharing);
        return { ok: true, ...shared };
      }
      // The agent's tool call is this request: when its connection goes (the MCP
      // child died, the turn was stopped) nobody is waiting for the answer, so
      // the hand-off is cancelled rather than left open for the user.
      const gone = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableEnded) gone.abort();
      });
      const result = await browser().handoff.request({
        ...rest,
        ...(timeoutSeconds !== undefined ? { timeoutMs: timeoutSeconds * 1000 } : {}),
        signal: gone.signal,
      });
      return { ok: true, ...result };
    } catch (err) {
      throw browserFailure(err);
    }
  });

  browserRoute('mouse', BrowserMouseBody, ({ chatId, tabId, ...pointer }) =>
    browser().mouse(chatId, tabId, pointer),
  );
  browserRoute('key', BrowserKeyBody, (b) => browser().key(b.chatId, b.tabId, b.keys));
  browserRoute('type', BrowserTypeBody, ({ tabId, ref, text, submit }) =>
    manager().type(tabId, ref, text, submit !== undefined ? { submit } : undefined),
  );
  browserRoute('fill_form', BrowserFillFormBody, (b) => manager().fillForm(b.tabId, b.fields));
  browserRoute('select', BrowserSelectBody, (b) => manager().select(b.tabId, b.ref, b.value));
  browserRoute('upload', BrowserUploadBody, (b) => manager().upload(b.tabId, b.filePaths, b.ref));
  browserRoute('screenshot', BrowserScreenshotBody, ({ tabId, ...shotOpts }) =>
    manager().screenshot(tabId, shotOpts),
  );
  browserRoute('close', BrowserTabIdBody, (b) => manager().close(b.tabId));
  browserRoute('navigate', BrowserNavigateBody, (b) =>
    manager().navigate(b.tabId, b.action, b.url),
  );
  browserRoute('switch_tab', BrowserTabIdBody, (b) => manager().switchTo(b.tabId));
  browserRoute('wait', BrowserWaitBody, ({ tabId, ...c }) => manager().waitFor(tabId, c));
  browserRoute('interact', BrowserInteractBody, ({ tabId, ...req }) =>
    manager().interact(tabId, req),
  );
  browserRoute('dialog', BrowserDialogBody, ({ tabId, ...req }) => manager().dialog(tabId, req));
  browserRoute('downloads', BrowserDownloadsBody, async (b) => ({
    downloads: await manager().downloadsOf(
      b.tabId,
      b.waitSeconds !== undefined ? b.waitSeconds * 1000 : undefined,
    ),
  }));
  browserRoute('state', BrowserStateBody, async ({ tabId, ...req }) => {
    const result = await browser().state(tabId, req);
    // `get` returns the state itself; everything else a small summary.
    return req.action === 'get' ? { state: result } : result;
  });
  browserRoute('eval', BrowserEvalBody, (b) =>
    manager().evaluate(b.tabId, b.expression, b.frameUrl ? { frameUrl: b.frameUrl } : {}),
  );
  browserRoute('console', BrowserConsoleBody, async ({ tabId, ...o }) => ({
    messages: await manager().consoleMessages(tabId, o),
  }));
  browserRoute('network', BrowserNetworkBody, ({ tabId, ...o }) => browser().network(tabId, o));
  browserRoute('viewport', BrowserViewportBody, ({ tabId, ...req }) =>
    manager().setViewport(tabId, req),
  );
  app.get('/internal/browser/tabs', async () => ({
    ok: true,
    tabs: await manager().tabs(),
  }));
}
