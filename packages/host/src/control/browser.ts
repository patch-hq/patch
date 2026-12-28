import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import {
  BrowserNotInstalledError,
  BrowserSandboxError,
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
import { SiteNotOpenError } from '../browserSites.js';
import { isRelated } from '../permission/reach.js';
import { chatChange, onChat } from '../permission/uses.js';
import { saidWords } from '../permission/words.js';
import { callerChat, callerOf } from './caller.js';
import { refuse, Refusal } from './errors.js';
import {
  browserClick,
  browserClose,
  browserConsole,
  browserDialog,
  browserDownloads,
  browserEval,
  browserFillForm,
  browserHandoff,
  browserInteract,
  browserKey,
  browserMouse,
  browserNavigate,
  browserNetwork,
  browserOpen,
  browserRead,
  browserScreenshot,
  browserSelect,
  browserState,
  browserSwitchTab,
  browserTabs,
  browserType,
  browserUpload,
  browserViewport,
  browserWait,
  type RouteDef,
  type RouteParts,
  type RouteResult,
} from '@patch/wire/control';
import { asks, open, type RouteKit } from './kit.js';

export interface BrowserDeps {
  daemon: Daemon;
}

/** The one error shape every `/internal/browser/*` route maps the same way. */
function browserFailure(err: unknown): Refusal {
  if (err instanceof Refusal) return err;
  if (
    err instanceof BrowserNotInstalledError ||
    err instanceof BrowserSandboxError ||
    err instanceof AppBrowserUnavailableError
  ) {
    return refuse(503, err.code, err);
  }
  if (err instanceof SiteNotOpenError) return refuse(403, err.code, err);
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

export function registerBrowser(app: FastifyInstance, kit: RouteKit, deps: BrowserDeps): void {
  const { daemon } = deps;

  const browser = (): BrowserService => daemon.browser;
  const manager = (): BrowserManager => browser().manager;

  /** Whether the caller is shown `tabId`: a tab is its opening chat's, and one with no chat recorded is anyone's. */
  const isShown = (req: FastifyRequest, tabId: string): boolean => {
    const owner = manager().ownerOf(tabId);
    const caller = callerOf(req);
    return owner === undefined || caller.kind === 'host' || isRelated(caller.chatId, owner, daemon);
  };

  /**
   * One JSON in, one JSON out; using another chat's tab is a change to that chat; every browser failure answers through `browserFailure`. The manager's answer is passed through, so it is
   * asserted to be the route's result.
   */
  const browserRoute = <D extends RouteDef & { body: object }>(
    entry: D,
    run: (
      body: RouteParts<D>['body'],
      req: FastifyRequest,
      reply: FastifyReply,
    ) => Promise<unknown> | unknown,
  ): void => {
    kit.route(
      app,
      entry,
      asks(({ body, req, reply }) => {
        const { tabId } = body as { tabId?: string };
        const owner = tabId === undefined ? undefined : manager().ownerOf(tabId);
        const what = entry.path.replace('/internal/browser/', '');
        return {
          uses:
            owner === undefined
              ? []
              : onChat(
                  req,
                  owner,
                  daemon,
                  chatChange(owner, `Use its browser: ${what}`, saidWords(body)),
                ),
          value: { route: entry.path, owner, body },
          run: async () => {
            try {
              const result = await run(body, req, reply);
              return {
                ok: true,
                ...(result && typeof result === 'object' ? result : {}),
              } as RouteResult<D>;
            } catch (err) {
              throw browserFailure(err);
            }
          },
        };
      }),
    );
  };

  browserRoute(browserOpen, ({ url, profile }, req) =>
    manager().open({
      url,
      ...(profile ? { profile: profile as BrowserProfile } : {}),
      chatId: callerChat(req),
    }),
  );
  browserRoute(browserRead, ({ tabId, ...readOpts }) => manager().read(tabId, readOpts));
  browserRoute(browserClick, (b) => manager().click(b.tabId, b.ref));

  // Blocks until the user finishes with the tab.
  browserRoute(browserHandoff, ({ timeoutSeconds, share, ...asked }, req, reply) => {
    const rest = { ...asked, chatId: callerChat(req) };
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

  browserRoute(browserMouse, ({ tabId, ...pointer }, req) =>
    browser().mouse(callerChat(req), tabId, pointer),
  );
  browserRoute(browserKey, (b, req) => browser().key(callerChat(req), b.tabId, b.keys));
  browserRoute(browserType, ({ tabId, ref, text, submit }) =>
    manager().type(tabId, ref, text, submit !== undefined ? { submit } : undefined),
  );
  browserRoute(browserFillForm, (b) => manager().fillForm(b.tabId, b.fields));
  browserRoute(browserSelect, (b) => manager().select(b.tabId, b.ref, b.value));
  browserRoute(browserUpload, (b) => manager().upload(b.tabId, b.filePaths, b.ref));
  browserRoute(browserScreenshot, ({ tabId, ...shotOpts }) =>
    manager().screenshot(tabId, shotOpts),
  );
  browserRoute(browserClose, (b) => manager().close(b.tabId));
  browserRoute(browserNavigate, (b) => manager().navigate(b.tabId, b.action, b.url));
  browserRoute(browserSwitchTab, (b) => manager().switchTo(b.tabId));
  browserRoute(browserWait, ({ tabId, ...c }) => manager().waitFor(tabId, c));
  browserRoute(browserInteract, ({ tabId, ...req }) => manager().interact(tabId, req));
  browserRoute(browserDialog, ({ tabId, ...req }) => manager().dialog(tabId, req));
  browserRoute(browserDownloads, async (b, req) => ({
    downloads: (
      await manager().downloadsOf(
        b.tabId,
        b.waitSeconds !== undefined ? b.waitSeconds * 1000 : undefined,
      )
    ).filter((d) => b.tabId !== undefined || isShown(req, d.tabId)),
  }));
  /**
   * The chat a state call is held to the open sites of, or undefined for the whole profile. The
   * profile is every chat's sign-ins, so a restricted run gets none of it.
   */
  const stateHeldTo = (req: FastifyRequest): string | undefined => {
    const caller = callerOf(req);
    if (caller.kind === 'host') return undefined;
    if (daemon.permissionMode.restrictedNow(caller.chatId)) {
      throw refuse(
        403,
        'restricted_run',
        'patch_browser_state is not available to a run started by outside content: the browser profile holds the sign-ins of every chat on this computer.',
      );
    }
    return caller.chatId;
  };

  browserRoute(browserState, async ({ tabId, ...asked }, req) => {
    const heldTo = stateHeldTo(req);
    const result = await browser().state(tabId, asked, heldTo);
    return {
      // `get` returns the state itself; everything else a small summary.
      ...(asked.action === 'get' ? { state: result } : (result as object)),
      // What was left out is said, or an agent takes a short list for the whole profile.
      ...(heldTo !== undefined ? { covers: "only the sites this chat's own tabs are on" } : {}),
    };
  });
  browserRoute(browserEval, (b) =>
    manager().evaluate(b.tabId, b.expression, b.frameUrl ? { frameUrl: b.frameUrl } : {}),
  );
  browserRoute(browserConsole, async ({ tabId, ...o }) => ({
    messages: await manager().consoleMessages(tabId, o),
  }));
  browserRoute(browserNetwork, ({ tabId, ...o }) => browser().network(tabId, o));
  browserRoute(browserViewport, ({ tabId, ...req }) => manager().setViewport(tabId, req));
  kit.route(
    app,
    browserTabs,
    open(async ({ req }) => ({
      ok: true,
      tabs: (await manager().tabs()).filter((t) => isShown(req, t.tabId)),
    })),
  );
}
