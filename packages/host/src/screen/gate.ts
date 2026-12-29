// The mode gate every screen call passes (spec/02 § Screen control — Mode): whether this chat may
// use the computer now, asking the person when it may not. It says nothing of who has the screen.

import type { ScreenMode } from '@patch/wire';
import type { PermissionResult } from '../chat/permissions.js';
import { abortable } from './abortable.js';
import { ScreenDeniedError, ScreenDisabledError } from './errors.js';
import type { ScreenCall } from './session.js';

/** The permission card's tool label; surfaces key "Always allow on <host>" off it. */
export const SCREEN_CONTROL_TOOL = 'Screen control';

/** Untouched this long, the computer counts as not in use (spec: 2 minutes, fixed). */
export const IDLE_FOR_MS = 2 * 60_000;

export interface GateDeps {
  mode: () => ScreenMode;
  setMode: (mode: ScreenMode) => void;
  /** The account's Computer use switch. Off, every screen action asks; approving is what turns it on. */
  experimental: () => boolean;
  /** This host's name, as the permission card says it. */
  hostName: () => string;
  /** Raise a permission card on the chat (the same path every tool approval takes). */
  askPermission: (chatId: string, tool: string, description: string) => Promise<PermissionResult>;
  /** When a person last used the computer; undefined when the platform cannot say. */
  personLastSeenAt: () => Promise<number | undefined>;
  now: () => number;
}

export class ScreenGate {
  private readonly allowed = new Set<string>();

  constructor(private readonly deps: GateDeps) {}

  /** The chat's approval is spent: its next call goes through the mode again. */
  revoke(chatId: string): void {
    this.allowed.delete(chatId);
  }

  /** A host turned down takes back what it gave. */
  revokeAll(): void {
    this.allowed.clear();
  }

  /** Someone has used this computer within the last 2 minutes, or the platform cannot tell. */
  private async inUse(): Promise<boolean> {
    const at = await this.deps.personLastSeenAt();
    return at === undefined || this.deps.now() - at < IDLE_FOR_MS;
  }

  /** Lets the call through, or fails it; may wait on the chat's permission card. */
  async pass(call: ScreenCall, allowedOnce: boolean): Promise<void> {
    const { chatId } = call;
    const mode = this.deps.mode();
    if (mode === 'disabled') throw new ScreenDisabledError();
    // Allowing one call says nothing about the chat's next.
    if (allowedOnce) return;
    // With Computer use off for the account, nothing is allowed without asking: the card's
    // Approve is what turns it on.
    const on = this.deps.experimental();
    if (this.allowed.has(chatId) || (on && mode === 'enabled')) return;
    const busy = mode === 'ask-when-in-use' ? await this.inUse() : false;
    if (on && mode === 'ask-when-in-use' && !busy) return;
    const result = await abortable(
      call.signal,
      this.deps.askPermission(
        chatId,
        SCREEN_CONTROL_TOOL,
        `Use the apps, screen, mouse and keyboard on ${this.deps.hostName()}.${busy ? ' Someone is using it right now.' : ''}`,
      ),
    );
    if (!result.approve) throw new ScreenDeniedError(result.denyMessage);
    if (this.deps.mode() === 'disabled') throw new ScreenDisabledError();
    this.allowed.add(chatId);
    if (result.sessionAllow === true) this.deps.setMode('enabled');
  }
}
