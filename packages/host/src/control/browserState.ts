// `patch_browser_state`: which sites' sign-ins a call touches, and what of that a person is asked about
// (spec/02 § State). The browser profile holds the sign-ins of every chat on this computer.

import type { SensitiveUse } from '@patch/wire';
import type { browserState, RouteParts } from '@patch/wire/control';
import { readStateFile } from '../browser.js';
import { placeOf } from '../browserHold.js';
import { namesBySite, siteOf, Sites } from '../browserSites.js';
import type { Daemon } from '../chatRunner.js';
import type { Work } from '../permission/work.js';
import type { ControlCaller } from './caller.js';
import { refuse } from './errors.js';

type Body = RouteParts<typeof browserState>['body'];
type Without<B> = B extends unknown ? Omit<B, 'tabId'> : never;
type Asked = Without<Body>;
type Puts = Extract<Asked, { action: 'set' | 'load' }>;
type Takes = Exclude<Asked, Puts>;

/** What an agent's call is measured against: where the tab is, and the chat's own open sites. */
interface Chat {
  page: string;
  own: Sites;
  restricted: boolean;
}

const COVERS =
  'only the sites this chat\'s own tabs are on. To ask for others, name them in `sites`, or give "all".';

function named(sites: readonly string[]): Sites {
  return new Sites(
    sites.map((text) => {
      const site = siteOf(text);
      if (site === undefined) throw refuse(400, 'invalid_input', `not a site: ${text}`);
      return site;
    }),
  );
}

/** A person's own terminal has the whole profile, and is never asked about it. */
export async function stateWork(
  daemon: Daemon,
  caller: ControlCaller,
  tabId: string,
  asked: Asked,
): Promise<Work<object>> {
  const { manager } = daemon.browser;
  const chat: Chat | undefined =
    caller.kind === 'host'
      ? undefined
      : {
          ...(await manager.sitesFrom(tabId, caller.chatId)),
          restricted: daemon.permissionMode.restrictedNow(caller.chatId),
        };

  /** Nothing to ask when it is all the chat's own and no outside content started the turn. */
  const uses = (
    isOwn: (own: Sites) => boolean,
    sites: 'all' | string[],
    more: { names?: string; file?: string },
  ): SensitiveUse[] =>
    chat === undefined || (!chat.restricted && isOwn(chat.own))
      ? []
      : [
          {
            action: 'computer.browser',
            subject: { computer: daemon.hostId, op: asked.action, sites, ...more },
          },
        ];

  /** localStorage is the page's own, so it is touched only while the tab is still on it. */
  const onPage = <T>(local: unknown, call: () => Promise<T>): Promise<T> =>
    local && chat ? manager.heldTo(tabId, placeOf(chat.page), call) : call();

  const put = (given: Puts): Work<object> => {
    const file = given.action === 'load' ? given.path : undefined;
    const state = given.action === 'load' ? readStateFile(given.path) : given;
    const local = given.action === 'set' ? given.localStorage : undefined;
    const all = {
      cookies: state.cookies ?? [],
      origins: [
        ...(state.origins ?? []),
        ...(local && chat
          ? [
              {
                origin: chat.page,
                localStorage: Object.entries(local).map(([name, value]) => ({ name, value })),
              },
            ]
          : []),
      ],
    };
    const bySite = namesBySite(all);
    const names = [...bySite].map(([site, its]) => `${site}: ${its.join(', ')}`).join('\n');
    return {
      uses: uses((own) => own.cover(all), [...bySite.keys()], { names, ...(file && { file }) }),
      value: { tabId, all, file },
      run: () => onPage(local, () => manager.stateSet(tabId, state)),
    };
  };

  const take = (given: Takes): Work<object> => {
    const sites =
      given.sites === undefined
        ? (chat?.own ?? 'all')
        : given.sites === 'all'
          ? 'all'
          : named(given.sites);
    // Clearing localStorage is for the page the tab is on, whatever sites are named.
    const clearing = given.action === 'clear' ? given : undefined;
    const page = clearing?.localStorage ? chat?.page : undefined;
    const ofProfile = clearing && !clearing.cookies ? new Sites([]) : sites;
    const touched =
      ofProfile === 'all'
        ? 'all'
        : [
            ...new Set([
              ...ofProfile.list(),
              ...(page === undefined ? [] : [siteOf(page) ?? page]),
            ]),
          ];
    const file = given.action === 'save' ? given.path : undefined;
    const run = async (): Promise<object> => {
      switch (given.action) {
        case 'get':
          return { state: await manager.stateGet(tabId, sites) };
        case 'save':
          return manager.stateSave(tabId, given.path, sites);
        case 'clear':
          await onPage(page, () => manager.stateClear(tabId, given, sites));
          return {};
      }
    };
    // What was left out is said, or an agent takes a short list for the whole profile.
    const covers = chat !== undefined && given.sites === undefined ? { covers: COVERS } : {};
    return {
      uses: uses(
        (own) => touched !== 'all' && touched.every((site) => own.hasOrigin(site)),
        touched,
        file === undefined ? {} : { file },
      ),
      value: { tabId, given, touched },
      run: async () => ({ ...(await run()), ...covers }),
    };
  };

  return asked.action === 'set' || asked.action === 'load' ? put(asked) : take(asked);
}
