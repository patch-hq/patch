import type { FastifyInstance, FastifyReply } from 'fastify';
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
import { parse, refuse, Refusal } from './errors.js';
import {
  BrowserOpenBody,
  BrowserHandoffBody,
  BrowserTabIdBody,
  BrowserMouseBody,
  BrowserKeyBody,
  BrowserClickBody,
  BrowserTypeBody,
  BrowserFillFormBody,
  BrowserSelectBody,
  BrowserUploadBody,
  BrowserReadBody,
  BrowserScreenshotBody,
  BrowserNavigateBody,
  BrowserWaitBody,
  BrowserInteractBody,
  BrowserDialogBody,
  BrowserDownloadsBody,
  BrowserStateBody,
  BrowserEvalBody,
  BrowserConsoleBody,
  BrowserNetworkBody,
  BrowserViewportBody,
} from './browserBodies.js';
import type { RouteKit } from './kit.js';

export interface BrowserDeps {
  daemon: Daemon;
}

/** The one error shape every `/internal/browser/*` route maps the same way. */
function browserFailure(err: unknown): Refusal {
  if (err instanceof Refusal) return err;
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

  const browser = (): BrowserService => daemon.browser;
  const manager = (): BrowserManager => browser().manager;

  /** One JSON in, one JSON out; every browser failure answers through `browserFailure`. */
  const browserRoute = <S extends z.ZodTypeAny>(
    name: string,
    schema: S,
    run: (body: z.infer<S>, reply: FastifyReply) => Promise<unknown> | unknown,
  ): void => {
    app.post(`/internal/browser/${name}`, async (req, reply) => {
      const input = parse(schema, req.body);
      try {
        const result = await run(input, reply);
        return { ok: true, ...(result && typeof result === 'object' ? result : {}) };
      } catch (err) {
        throw browserFailure(err);
      }
    });
  };

  browserRoute('open', BrowserOpenBody, ({ chatId, url, profile }) =>
    manager().open({ url, ...(profile ? { profile: profile as BrowserProfile } : {}), chatId }),
  );
  browserRoute('read', BrowserReadBody, ({ tabId, ...readOpts }) =>
    manager().read(tabId, readOpts),
  );
  browserRoute('click', BrowserClickBody, (b) => manager().click(b.tabId, b.ref));

  // Blocks until the user finishes with the tab.
  browserRoute('handoff', BrowserHandoffBody, ({ timeoutSeconds, share, ...rest }, reply) => {
    if (share === true) {
      if (rest.callbackPort !== undefined || timeoutSeconds !== undefined) {
        throw refuse(
          400,
          'invalid_input',
          'share cannot be combined with callbackPort or timeoutSeconds',
        );
      }
      const { branchId: _branch, ...sharing } = rest;
      return browser().handoff.share(sharing);
    }
    // The agent's tool call is this request: when its connection goes (the MCP child died, the
    // turn was stopped) nobody is waiting for the answer, so the hand-off is cancelled.
    const gone = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) gone.abort();
    });
    return browser().handoff.request({
      ...rest,
      ...(timeoutSeconds !== undefined ? { timeoutMs: timeoutSeconds * 1000 } : {}),
      signal: gone.signal,
    });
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
