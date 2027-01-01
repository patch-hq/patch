import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Use as Needed } from '@patch/wire/access';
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
import { pageAt } from '../browserAddress.js';
import { placeOf, TabMovedError } from '../browserHold.js';
import { isSameServer } from '../browserSites.js';
import { pathOfPinned, pinFile, type PinnedFile } from '../chatFiles.js';
import { isRelated } from '../permission/reach.js';
import { turnFor, worksFor } from '../permission/turn.js';
import { chatChange, onChat } from '../permission/uses.js';
import { saidWords } from '../permission/words.js';
import { openWords } from '../screen/words.js';
import { callerChat, callerOf } from './caller.js';
import { refuse, Refusal } from './errors.js';
import { handingOut, reading } from './handOut.js';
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
import { stateWork } from './browserState.js';
import { asks, open, type RouteKit } from './kit.js';

export interface BrowserDeps {
  daemon: Daemon;
  /** The address of the account's own Patch, as this host has it. */
  serverOrigin: () => string;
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
  if (err instanceof TabNotFoundError || err instanceof RefNotFoundError) {
    return refuse(404, err.code, err);
  }
  if (
    err instanceof TabInHandoffError ||
    err instanceof UserDrivingError ||
    err instanceof UserHandedBackError ||
    err instanceof BrowserStoppedError ||
    err instanceof TabMovedError
  ) {
    return refuse(409, err.code, err);
  }
  return refuse(400, 'browser_error', err);
}

const answered = async <T>(run: () => T | Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    throw browserFailure(err);
  }
};

/** What a body says about the tab it is for. */
interface Target {
  tabId?: string;
  url?: string;
  profile?: BrowserProfile;
}

/** Where a call sends its tab, as the browser reads the address; one it would not open is refused here. */
const placeTo = ({ url }: Target): string => {
  try {
    return url ? placeOf(pageAt(url)) : '';
  } catch (err) {
    throw browserFailure(err);
  }
};

/** How a call uses its tab: where it is, only looking there, by sending it to an address, by giving it to the person, or not at all. */
type Use = 'stays' | 'looks' | 'goes' | 'hands over' | 'nothing';
const looks = (): Use => 'looks';

const siteUse = (daemon: Daemon, chatId: string, site: string): Needed => ({
  request: 'browser.use',
  subject: { computer: daemon.hostId, site, turn: turnFor(chatId, daemon) },
});

export function registerBrowser(app: FastifyInstance, kit: RouteKit, deps: BrowserDeps): void {
  const { daemon } = deps;
  const { fileRoots, toShow } = handingOut(daemon);

  const browser = (): BrowserService => daemon.browser;
  const manager = (): BrowserManager => browser().manager;

  /** Whether the caller is shown `tabId`: a tab is its opening chat's, and one with no chat recorded is anyone's. */
  const isShown = (req: FastifyRequest, tabId: string): boolean => {
    const owner = manager().ownerOf(tabId);
    const caller = callerOf(req);
    return owner === undefined || caller.kind === 'host' || isRelated(caller.chatId, owner, daemon);
  };

  /** What using the tab a body names needs: another chat's tab is a change to that chat. */
  const tabUses = (req: FastifyRequest, entry: RouteDef, body: object, how: Use) => {
    const { tabId } = body as { tabId?: string };
    const owner = tabId === undefined ? undefined : manager().ownerOf(tabId);
    const caller = callerOf(req);
    // Its own tabs are its to use, and those of the chats it is a subagent of to look at: a restricted turn is asked about the site instead.
    const isFree = (chatId: string) =>
      caller.kind === 'chat' &&
      (how === 'looks' ? worksFor(caller.chatId, daemon) : [caller.chatId]).includes(chatId);
    const what = entry.path.replace('/internal/browser/', '');
    return {
      uses:
        owner === undefined || isFree(owner)
          ? []
          : onChat(
              req,
              owner,
              daemon,
              chatChange(owner, `Use its browser: ${what}`, saidWords(body)),
            ),
      value: { route: entry.path, owner, body },
    };
  };

  /** Whether outside content started what the caller does now. */
  const isRestricted = (req: FastifyRequest): boolean => {
    const caller = callerOf(req);
    return caller.kind === 'chat' && daemon.permissionMode.restrictedNow(caller.chatId);
  };

  /** Where a call would use more than the public internet, the signed-in browser or this computer's network: a site, blank, or undefined when it does not. */
  const usersUse = (req: FastifyRequest, how: Use, body: Target): string | undefined => {
    if (how === 'nothing' || callerOf(req).kind !== 'chat') return undefined;
    const at = body.tabId === undefined ? undefined : manager().usersPlace(body.tabId);
    const reaches = body.tabId === undefined ? body.profile !== 'logged-out' : at !== undefined;
    return reaches && how === 'goes' ? placeTo(body) : at;
  };

  /** Opening the account's own Patch, or acting in it, is asked about every time, whoever started the turn. */
  const patchUse = (entry: RouteDef, how: Use, body: Target): Needed[] => {
    if (how !== 'goes' && how !== 'stays') return [];
    const at = how === 'goes' ? placeTo(body) : body.tabId && manager().usersPlace(body.tabId);
    if (!at || !isSameServer(at, deps.serverOrigin())) return [];
    const change =
      how === 'goes'
        ? `${openWords({ url: body.url ?? '' })} in the agent browser`
        : `Use the agent browser: ${entry.path.replace('/internal/browser/', '')} ${saidWords(body)}`;
    const subject = { computer: daemon.hostId, change, patch: true as const };
    return [{ request: 'screen.use', subject }];
  };

  /**
   * One JSON in, one JSON out. The manager's answer is passed through, so it is asserted to be the route's
   * result. `how` a call uses its tab matters to a restricted run, which a person is asked about site by site.
   * `run` is given the files a call `sends`, as they were judged.
   */
  const browserRoute = <D extends RouteDef & { body: object }>(
    entry: D,
    run: (
      body: RouteParts<D>['body'],
      req: FastifyRequest,
      reply: FastifyReply,
      files: PinnedFile[],
    ) => Promise<unknown> | unknown,
    how: (body: RouteParts<D>['body']) => Use = () => 'stays',
    sends: (body: RouteParts<D>['body'], req: FastifyRequest) => PinnedFile[] = () => [],
  ): void => {
    kit.route(
      app,
      entry,
      asks(({ body, req, reply }) => {
        const target = body as Target;
        const use = how(body);
        const tab = tabUses(req, entry, body as object, use);
        const place = usersUse(req, use, target);
        const files = sends(body, req);
        const sent = files.map(toShow);
        const call = () => run(body, req, reply, files);
        const held = async (at: string): Promise<unknown> => {
          if (use === 'stays' || use === 'looks') return manager().heldTo(target.tabId!, at, call);
          if (use === 'hands over') {
            await manager().heldTo(target.tabId!, at, () => undefined);
            return call();
          }
          const went = (await call()) as { tabId?: string };
          return { ...went, ...(await manager().arrivedAt(went.tabId ?? target.tabId!, at)) };
        };
        const asked = place ? [siteUse(daemon, callerChat(req), place)] : [];
        const uses = [...tab.uses, ...sent.flatMap((s) => s.uses), ...patchUse(entry, use, target)];
        return {
          uses: [...uses, ...asked],
          // For the site alone one approval covers every call, so nothing of this one is in it.
          value:
            asked.length > 0 && uses.length === 0
              ? null
              : { ...tab.value, files: sent.map((s) => s.file) },
          run: async () => {
            const result = await answered(() => (place === undefined ? call() : held(place)));
            return {
              ok: true,
              ...(result && typeof result === 'object' ? result : {}),
            } as RouteResult<D>;
          },
        };
      }),
    );
  };

  browserRoute(
    browserOpen,
    ({ url, profile }, req) =>
      manager().open({
        url,
        ...(profile ? { profile: profile as BrowserProfile } : {}),
        chatId: callerChat(req),
        publicOnly: isRestricted(req),
      }),
    () => 'goes',
  );
  browserRoute(browserRead, ({ tabId, ...readOpts }) => manager().read(tabId, readOpts), looks);
  browserRoute(browserClick, (b) => manager().click(b.tabId, b.ref));

  // Blocks until the user finishes with the tab.
  browserRoute(
    browserHandoff,
    ({ timeoutSeconds, share, ...asked }, req, reply) => {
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
    },
    () => 'hands over',
  );

  browserRoute(browserMouse, ({ tabId, ...pointer }, req) =>
    browser().mouse(callerChat(req), tabId, pointer),
  );
  browserRoute(browserKey, (b, req) => browser().key(callerChat(req), b.tabId, b.keys));
  browserRoute(browserType, ({ tabId, ref, text, submit }) =>
    manager().type(tabId, ref, text, submit !== undefined ? { submit } : undefined),
  );
  browserRoute(browserFillForm, (b) => manager().fillForm(b.tabId, b.fields));
  browserRoute(browserSelect, (b) => manager().select(b.tabId, b.ref, b.value));
  browserRoute(
    browserUpload,
    ({ tabId, filePaths, ref }, req, _reply, files) =>
      manager().upload(
        tabId,
        callerOf(req).kind === 'host' ? filePaths : files.map(pathOfPinned),
        ref,
      ),
    () => 'stays',
    ({ filePaths }, req) => {
      const caller = callerOf(req);
      if (caller.kind === 'host') return [];
      const roots = fileRoots(caller.chatId);
      return reading('upload_file_not_found', () => filePaths.map((path) => pinFile(roots, path)));
    },
  );
  browserRoute(
    browserScreenshot,
    ({ tabId, ...shotOpts }) => manager().screenshot(tabId, shotOpts),
    looks,
  );
  browserRoute(
    browserClose,
    (b) => manager().close(b.tabId),
    () => 'nothing',
  );
  browserRoute(
    browserNavigate,
    (b) => manager().navigate(b.tabId, b.action, b.url),
    (b) => (b.action === 'goto' ? 'goes' : 'stays'),
  );
  browserRoute(browserSwitchTab, (b) => manager().switchTo(b.tabId), looks);
  browserRoute(browserWait, ({ tabId, ...c }) => manager().waitFor(tabId, c), looks);
  browserRoute(browserInteract, ({ tabId, ...req }) => manager().interact(tabId, req));
  browserRoute(browserDialog, ({ tabId, ...req }) => manager().dialog(tabId, req));
  browserRoute(
    browserDownloads,
    async (b, req) => ({
      downloads: (
        await manager().downloadsOf(
          b.tabId,
          b.waitSeconds !== undefined ? b.waitSeconds * 1000 : undefined,
        )
      ).filter(
        (d) =>
          b.tabId !== undefined ||
          (isShown(req, d.tabId) && (!isRestricted(req) || manager().isPublicOnly(d.tabId))),
      ),
    }),
    looks,
  );
  kit.route(
    app,
    browserState,
    asks(async ({ body, req }) => {
      const { tabId, ...asked } = body;
      const tab = tabUses(req, browserState, body, 'stays');
      const state = await answered(() =>
        stateWork(daemon, callerOf(req), deps.serverOrigin(), tabId, asked),
      );
      return {
        uses: [...tab.uses, ...state.uses],
        value: { ...tab.value, state: state.value },
        run: async () => ({ ok: true as const, ...(await answered(state.run)) }),
      };
    }),
  );
  browserRoute(browserEval, (b) =>
    manager().evaluate(b.tabId, b.expression, b.frameUrl ? { frameUrl: b.frameUrl } : {}),
  );
  browserRoute(
    browserConsole,
    async ({ tabId, ...o }) => ({
      messages: await manager().consoleMessages(tabId, o),
    }),
    looks,
  );
  browserRoute(browserNetwork, ({ tabId, ...o }) => browser().network(tabId, o), looks);
  browserRoute(browserViewport, ({ tabId, ...req }) => manager().setViewport(tabId, req), looks);
  kit.route(
    app,
    browserTabs,
    open(async ({ req }) => ({
      ok: true,
      tabs: (await manager().tabs())
        .filter((t) => isShown(req, t.tabId))
        .map((t) =>
          isRestricted(req) && !manager().isPublicOnly(t.tabId)
            ? { ...t, title: '', url: placeOf(t.url) }
            : t,
        ),
    })),
  );
}
