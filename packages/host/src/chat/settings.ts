import {
  SPECIAL_THREAD_IDS,
  closestPermissionModeForModel,
  isReservedSpecialThread,
  modelSupportsEffort,
  type EffortLevel,
} from '@patch/wire';
import { harnessOfModel } from '../harnesses.js';
import type { ChatPart } from './context.js';
import {
  EffortNotSupportedError,
  NoModelCatalogueError,
  ProviderSwitchNeedsNewChatError,
  UnknownModelError,
} from './errors.js';

export type ChatSettingsHost = ChatPart<
  'lifecycle' | 'parks' | 'permissionMode',
  'hostId' | 'knownModelIds'
>;

/** What can change about a chat after it exists: its model, the account it is locked to, its effort. */
export class ChatSettings {
  constructor(private readonly host: ChatSettingsHost) {}

  /**
   * Change the model this chat runs on (spec/04 § Model). Takes effect on the
   * chat's NEXT turn: `runQuery` reads `state.model` as it starts, so a turn
   * already in flight keeps the model it began on and is not interrupted.
   *
   * Validated against the host's live catalogue when one is wired, and REFUSED
   * — leaving the chat on the model it was already running — when the id is not
   * offered or the catalogue cannot be read. Written through to the chat's meta
   * so the change outlives this host, then announced with a `chat.state` so
   * every surface holding the chat converges on it.
   *
   * The host's last-used model is deliberately NOT updated: that value seeds
   * what NEW chats start on, and a change scoped to one chat must not silently
   * repoint every future spawn (spec/04 § Model).
   */
  async setModel(
    chatId: string,
    model: string,
    opts?: {
      /** spec/04 § History — "switch and compact": the cheap path for a huge
       * chat. Ignored (falls through to the default full native handoff) when
       * this isn't actually a cross-provider switch, or the outgoing harness
       * has no digest generator configured for it. */
      compact?: boolean;
      /** Once the model has changed, run the turn this chat owes on it. */
      retry?: boolean;
    },
  ): Promise<void> {
    const { host } = this;
    const s = host.chatState.require(chatId);
    if (host.opts.knownModelIds) {
      let known: ReadonlySet<string>;
      try {
        known = await host.opts.knownModelIds();
      } catch (err) {
        // Can't check ⇒ can't honour. Reported as "this host has no
        // catalogue" because from the caller's side that is exactly the
        // situation: there is no list to pick from right now.
        throw new NoModelCatalogueError(host.opts.hostId, (err as Error).message);
      }
      if (!known.has(model)) throw new UnknownModelError(host.opts.hostId, model);
      // Re-read: awaiting the catalogue yields, so the chat could have been
      // deleted underneath us. Mutating a state object that is no longer in the
      // registry would write the change nowhere and report success.
      host.chatState.require(chatId);
    }
    // spec/04 § Provider switches — a chat keeps one provider for its life.
    // Choosing another provider's model starts a new linked chat, which the
    // surface asks the server to draft; a request that still arrives here
    // (an older surface) is refused and the chat keeps its model.
    if (
      !isReservedSpecialThread(chatId) &&
      s.model !== undefined &&
      harnessOfModel(s.model) !== harnessOfModel(model)
    ) {
      throw new ProviderSwitchNeedsNewChatError(chatId, s.model, model);
    }
    s.model = model;
    host.metaStore.update(chatId, (m) => {
      const { switchedFrom: _dropped, ...rest } = m;
      void _dropped;
      return { ...rest, model };
    });
    // Approval mode follows the provider: a mode the new model cannot run moves
    // to its static closest (wire `closestPermissionModeForModel`), recorded as
    // an automatic change so the transcript says it was not the user's pick.
    const current = host.permissionMode.of(chatId);
    const closest = closestPermissionModeForModel(current, model);
    if (closest !== current) host.permissionMode.automatic(chatId, closest);
    host.emitState(chatId);
    // After the state is out, so the re-sent turn starts on the new model.
    if (opts?.retry) host.parks.resumeNow(chatId);
  }

  /**
   * Put the Manager on the account's `specialThreadModel`
   * (Settings → Manager; spec/06 § Session rotation). Each thread already on it
   * is left alone; the rest switch like any mid-chat model change, from their
   * next turn. A model this host does not offer is refused, naming it.
   */
  async applySpecialThreadModel(model: string): Promise<void> {
    const { host } = this;
    for (const chatId of Object.values(SPECIAL_THREAD_IDS)) {
      const s = host.chatState.get(chatId);
      if (!s || s.model === model) continue;
      await this.setModel(chatId, model);
    }
  }

  /**
   * Lock this chat to another shared account from its next turn, or (`null`)
   * hand the choice back to the account strategy (spec/10 § Backend
   * credentials — preferred account). Written through to meta so it outlives
   * this host. Whether the host holds the account is the caller's check.
   */
  setPreferredAccount(chatId: string, accountId: string | null): void {
    const { host } = this;
    let previous: string | undefined;
    host.lifecycle.changeChat(
      chatId,
      (s) => {
        previous = s.preferredAccountId;
        if (accountId === null) delete s.preferredAccountId;
        else s.preferredAccountId = accountId;
        return { preferredAccountId: accountId ?? undefined };
      },
      { touch: false },
    );
    // Subagents inherit the parent's lock, so they follow it when it moves.
    // Only those still on the old lock: one given its own account stays there.
    if (previous !== undefined && previous !== accountId) {
      for (const child of host.chatState.list()) {
        if (child.subagent?.parentChatId === chatId && child.preferredAccountId === previous) {
          this.setPreferredAccount(child.chatId, accountId);
        }
      }
    }
    // A chat waiting out its old account's limit has a new account to try.
    if (host.parks.waitingOnCredit(chatId)) {
      host.parks.resumeNow(chatId);
    }
  }

  /**
   * Set this chat's Claude thinking-effort override from its NEXT turn
   * (spec/04 § Effort), or clear it with `effort: null`. Unlike `setChatModel`
   * there IS a clear reading — `null` is a real, requestable value meaning "no
   * override, let the model decide" — so it is not required to carry a level.
   *
   * Refused when the chat's current model is not on the Claude backend
   * (`EffortNotSupportedError`): Codex has no equivalent option, and the chat
   * must not be left thinking it switched when it did not.
   */
  async setEffort(chatId: string, effort: EffortLevel | null): Promise<void> {
    const { host } = this;
    host.lifecycle.changeChat(
      chatId,
      (s) => {
        if (!modelSupportsEffort(s.model)) throw new EffortNotSupportedError(chatId, s.model);
        s.effort = effort ?? undefined;
        return { effort: effort ?? undefined };
      },
      { touch: false },
    );
  }

  /**
   * How many of this host's chats are running on something other than the mode
   * a chat created right now would be stamped with (`host.host`). Every chat
   * carries a mode, so counting chats that HAVE one would only ever report the
   * chat count.
   */
  permissionOverrideCount(): number {
    const { host } = this;
    const dflt = host.permissionMode.default();
    let n = 0;
    for (const c of host.chatState.list()) {
      if (c.permissionMode !== undefined && c.permissionMode !== dflt) n++;
    }
    return n;
  }
}
