// `patch_browser_state`: which sites' sign-ins a call touches, and what of that a person is asked about
// (spec/02 § State). The browser profile holds the sign-ins of every chat on this computer.

import type { SensitiveUse } from '@patch/wire';
import type { browserState, RouteParts } from '@patch/wire/control';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseState } from '../browser.js';
import { placeOf } from '../browserHold.js';
import { isSameServer, namesBySite, siteOf, Sites, type SomeState } from '../browserSites.js';
import { pinFile, placeOf as filePlaceOf, readPinned, writePlaced } from '../chatFiles.js';
import type { Daemon } from '../chatRunner.js';
import type { Work } from '../permission/work.js';
import type { ControlCaller } from './caller.js';
import { refuse } from './errors.js';
import { handingOut, reading } from './handOut.js';

type Body = RouteParts<typeof browserState>['body'];
type Without<B> = B extends unknown ? Omit<B, 'tabId'> : never;
type Asked = Without<Body>;
type Puts = Extract<Asked, { action: 'set' | 'load' }>;
type Takes = Exclude<Asked, Puts>;

/** What an agent's call is measured against: where the tab is, whether the user signs in there, and the chat's own open sites. */
interface Chat {
  page: string;
  signedIn: boolean;
  own: Sites;
  restricted: boolean;
}

interface Given {
  uses: SensitiveUse[];
  state: SomeState | Extract<Puts, { action: 'set' }>;
  /** Why a file beyond the chat's folders cannot be loaded: said only once a person has let it be read. */
  trouble?: unknown;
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
  /** The address of the account's own Patch, where every call is asked about. */
  patch: string,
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

  const isPatch = (site: string): boolean => isSameServer(site, patch);

  /** Nothing to ask when it is all the chat's own, none of it Patch's, and no outside content started the turn. */
  const uses = (
    isOwn: (own: Sites) => boolean,
    touchesPatch: boolean,
    sites: 'all' | string[],
    more: { names?: string; file?: string },
  ): SensitiveUse[] => {
    if (chat === undefined) return [];
    const onPatch = touchesPatch || isPatch(chat.page);
    if (!onPatch && !chat.restricted && isOwn(chat.own)) return [];
    const computer = daemon.hostId;
    const change = `Use the agent browser: state ${asked.action}`;
    return [
      { action: 'computer.browser', subject: { computer, op: asked.action, sites, ...more } },
      ...(onPatch
        ? [{ action: 'computer.screen' as const, subject: { computer, change, patch: true } }]
        : []),
    ];
  };

  /** localStorage is the page's own, so it is touched only while the tab is still on it. */
  const onPage = <T>(local: unknown, call: () => Promise<T>): Promise<T> =>
    local && chat ? manager.heldTo(tabId, placeOf(chat.page), call) : call();

  /** The state in a file, and what reading it needs: as `handingOut` says, for its sites get what it holds. */
  const saved = (path: string): Given => {
    if (caller.kind === 'host') return { uses: [], state: parseState(readFileSync(path), path) };
    const { fileRoots, toShow } = handingOut(daemon);
    const pinned = reading('state_file_not_found', () => pinFile(fileRoots(caller.chatId), path));
    const { uses } = toShow(pinned);
    try {
      const state = reading('state_file_not_found', () => parseState(readPinned(pinned), path));
      return { uses, state };
    } catch (trouble) {
      if (pinned.own) throw trouble;
      return { uses, state: {}, trouble };
    }
  };

  /** Where the state goes, a relative path from the chat's folder as its own tools take one, and leave to write there. */
  const toSave = (named: string) => {
    const { fileRoots, toShow } = handingOut(daemon);
    const place =
      caller.kind === 'host'
        ? { realPath: named, own: true }
        : reading('state_file_not_found', () =>
            filePlaceOf(fileRoots(caller.chatId), named, 'write'),
          );
    const path = place.realPath;
    return {
      path,
      uses: toShow({ ...place, op: 'write' }).uses,
      /** Only counts are said of it. */
      write: ({ cookies, origins }: Awaited<ReturnType<typeof manager.stateGet>>) => {
        const text = JSON.stringify({ cookies, origins }, null, 2);
        if (caller.kind === 'host') writeFileSync(path, text, { mode: 0o600 });
        else writePlaced(path, text);
        return { path, cookies: cookies.length, origins: origins.length };
      },
    };
  };

  const put = (given: Puts): Work<object> => {
    const file = given.action === 'load' ? given.path : undefined;
    const {
      uses: reads,
      state,
      trouble,
    }: Given = given.action === 'load' ? saved(given.path) : { uses: [], state: given };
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
      uses: [
        ...reads,
        ...uses(
          (own) => own.cover(all),
          all.origins.some((o) => isPatch(o.origin)) ||
            all.cookies.some((c) => new Sites([patch]).hasCookie(c)),
          [...bySite.keys()],
          { names, ...(file && { file }) },
        ),
      ],
      value: { tabId, all, file },
      run: () => {
        if (trouble) throw trouble;
        return onPage(local, () => manager.stateSet(tabId, state));
      },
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
    const saving = given.action === 'save' ? toSave(given.path) : undefined;
    const run = async (): Promise<object> => {
      switch (given.action) {
        case 'get':
          return { state: await manager.stateGet(tabId, sites) };
        case 'save':
          return saving!.write(await manager.stateGet(tabId, sites));
        case 'clear':
          await onPage(page, () => manager.stateClear(tabId, given, sites));
          return {};
      }
    };
    // What was left out is said, or an agent takes a short list for the whole profile.
    const covers = chat !== undefined && given.sites === undefined ? { covers: COVERS } : {};
    // Using a sign-in is the browser's work and free; its values out of the browser are the sign-in itself.
    const takesSignIns = given.action !== 'clear' && chat?.signedIn === true;
    return {
      uses: [
        ...(saving?.uses ?? []),
        ...uses(
          (own) =>
            !takesSignIns && touched !== 'all' && touched.every((site) => own.hasOrigin(site)),
          touched === 'all' || touched.some(isPatch),
          touched,
          saving === undefined ? {} : { file: saving.path },
        ),
      ],
      value: { tabId, given, touched, file: saving?.path },
      run: async () => ({ ...(await run()), ...covers }),
    };
  };

  return asked.action === 'set' || asked.action === 'load' ? put(asked) : take(asked);
}
