import type { Logger } from 'pino';
import {
  BrowserManager,
  type AppBrowserLink,
  type PointerRequest,
  type StorageState,
} from './browser.js';
import { BrowserHandoff, type BrowserHandoffOptions } from './browserHandoff.js';
import type { ChatEventsPort } from './chat/events.js';
import type { WebBotAuthConfig } from './webBotAuth.js';

/** The permission card's tool label for computer use; the web card keys its "Always allow" wording off it. */
export const COMPUTER_USE_TOOL = 'Computer use';

export interface BrowserServiceHost {
  readonly events: ChatEventsPort;
  readonly logger: Logger;
  requestPermission(
    chatId: string,
    tool: string,
    args: Record<string, unknown>,
    description: string,
  ): Promise<{ approve: boolean; denyMessage?: string; sessionAllow?: boolean }>;
  blockers: BrowserHandoffOptions['blockers'];
  onWaitingChange(chatId: string): void;
}

export interface BrowserServiceOptions {
  /** Injected by tests that need a fake Chromium. */
  manager?: BrowserManager;
  root: string;
  webBotAuth?: WebBotAuthConfig;
  appBrowser?: AppBrowserLink;
  /** A standing "Always allow" stored for the whole host. Omitted: no grant can be stored, every chat asks. */
  computerUse?: { alwaysAllowed: () => boolean; setAlwaysAllowed: () => void };
}

type Shot = { data: string; mimeType: string; width: number; height: number };

export type BrowserStateRequest =
  | { action: 'get'; domain?: string }
  | {
      action: 'set';
      cookies?: Array<Record<string, unknown>>;
      origins?: StorageState['origins'];
      localStorage?: Record<string, string>;
    }
  | { action: 'save'; path: string; domain?: string }
  | { action: 'load'; path: string }
  | { action: 'clear'; cookies?: boolean; localStorage?: boolean };

/**
 * The agent browser (spec/02 § Browser): one real Chromium this host owns, the
 * hand-off a user takes over a tab through, and the gate that keeps computer
 * use off until a person has allowed it.
 */
export class BrowserService {
  readonly manager: BrowserManager;
  readonly handoff: BrowserHandoff;
  private readonly computerUseAllowedChats = new Set<string>();

  constructor(
    private readonly host: BrowserServiceHost,
    private readonly opts: BrowserServiceOptions,
  ) {
    this.manager =
      opts.manager ??
      new BrowserManager({
        root: opts.root,
        logger: host.logger.child({ component: 'browser' }),
        ...(opts.webBotAuth ? { webBotAuth: opts.webBotAuth } : {}),
        ...(opts.appBrowser ? { appBrowser: opts.appBrowser } : {}),
        onActivity: (chatId) => this.emitStatus(chatId),
      });
    this.handoff = new BrowserHandoff({
      browser: this.manager,
      emit: (e) => host.events.emit(e),
      logger: host.logger.child({ component: 'browser-handoff' }),
      blockers: host.blockers,
      onWaitingChange: (chatId) => host.onWaitingChange(chatId),
    });
  }

  /** The chat's browser, as its surfaces show it beside Watch and Stop (`patch.browser_view.status`). */
  private emitStatus(chatId: string): void {
    const st = this.manager.statusForChat(chatId);
    this.host.events.emit({
      type: 'patch.browser_view.status',
      chatId,
      active: st.active,
      ...(st.action ? { action: st.action } : {}),
      tabs: st.tabs.map(({ tabId, url, handedOff, driver, cursor, appTarget }) => ({
        tabId,
        url,
        handedOff,
        ...(driver === 'user' ? { driver } : {}),
        ...(cursor ? { cursor } : {}),
        ...(appTarget ? { appTarget } : {}),
      })),
      ...(st.openedAt !== undefined ? { since: st.openedAt } : {}),
    });
  }

  /**
   * Computer use is off by default. A standing "Always allow" lets every chat
   * through; otherwise the first use in a chat asks Deny / Allow / Always
   * allow. Allow covers the rest of THIS chat; Deny throws, so the tool call
   * fails with the reason.
   */
  private async requireComputerUse(chatId: string): Promise<void> {
    if (this.opts.computerUse?.alwaysAllowed()) return;
    if (this.computerUseAllowedChats.has(chatId)) return;
    const result = await this.host.requestPermission(
      chatId,
      COMPUTER_USE_TOOL,
      {},
      'Let this chat click, drag, scroll and press keys in the agent browser by screen position.',
    );
    if (!result.approve) {
      throw new Error(
        result.denyMessage ?? 'Computer use was denied by the user. Do not retry; ask them first.',
      );
    }
    this.computerUseAllowedChats.add(chatId);
    if (result.sessionAllow === true) this.opts.computerUse?.setAlwaysAllowed();
  }

  private async screenshotWithSize(tabId: string): Promise<Shot> {
    const shot = await this.manager.screenshot(tabId);
    return { ...shot, ...(await this.manager.viewport(tabId)) };
  }

  /** `patch_browser_mouse` — acts, then returns a fresh screenshot plus its viewport size. */
  async mouse(chatId: string, tabId: string, req: PointerRequest): Promise<Shot> {
    await this.requireComputerUse(chatId);
    await this.manager.pointer(tabId, req);
    return this.screenshotWithSize(tabId);
  }

  /** `patch_browser_key` — acts, then returns a fresh screenshot plus its viewport size. */
  async key(chatId: string, tabId: string, keys: string[]): Promise<Shot> {
    await this.requireComputerUse(chatId);
    await this.manager.pressKeys(tabId, keys);
    return this.screenshotWithSize(tabId);
  }

  /** `patch_browser_state`. */
  state(tabId: string, req: BrowserStateRequest): Promise<unknown> {
    switch (req.action) {
      case 'get':
        return this.manager.stateGet(tabId, req.domain);
      case 'set': {
        const { action: _a, ...state } = req;
        return this.manager.stateSet(tabId, state);
      }
      case 'save':
        return this.manager.stateSave(tabId, req.path, req.domain);
      case 'load':
        return this.manager.stateLoad(tabId, req.path);
      case 'clear':
        return this.manager.stateClear(tabId, req).then(() => ({}));
    }
  }

  /** `patch_browser_network`. */
  async network(
    tabId: string,
    opts: Parameters<BrowserManager['networkRequests']>[1] & { bodyOf?: number },
  ) {
    if (opts?.bodyOf !== undefined)
      return { body: await this.manager.responseBody(tabId, opts.bodyOf) };
    return { requests: this.manager.networkRequests(tabId, opts) };
  }

  /** `patch.browser_view.*` events come from a surface with no reply channel, so a failure is reported into the chat. */
  private async fromSurface(chatId: string, what: string, run: () => unknown): Promise<void> {
    try {
      await run();
    } catch (err) {
      this.host.events.backgroundFailure(chatId, what, err);
    }
  }

  /** `patch.browser_view.open`: a tab the person drives, at the address they typed. */
  viewOpen(chatId: string, address: string): Promise<void> {
    return this.fromSurface(chatId, 'browser view: could not open the typed address', () =>
      this.handoff.open(chatId, address),
    );
  }

  /** `patch.browser_view.drive`: Take over / Hand back. */
  viewDrive(chatId: string, tabId: string, driver: 'agent' | 'user'): Promise<void> {
    return this.fromSurface(chatId, 'browser view: drive failed', () =>
      this.handoff.drive(chatId, tabId, driver),
    );
  }

  /** `patch.browser_view.stop`: the user stops this chat's browsing. */
  viewStop(chatId: string): Promise<void> {
    return this.fromSurface(chatId, 'browser: stop for chat failed', () =>
      this.manager.stopChat(chatId),
    );
  }

  /** Release Patch-owned browser renderers once a chat has no turn left to run. */
  closeForChat(chatId: string): void {
    void this.manager.closeOwnedByChat(chatId).catch((err: unknown) => {
      this.host.events.backgroundFailure(
        chatId,
        'browser: failed to close completed chat work',
        err,
      );
    });
  }

  /** Close every open browser tab/context and the manager's own Xvfb. */
  async dispose(): Promise<void> {
    this.handoff.dispose();
    await this.manager.dispose();
  }
}
