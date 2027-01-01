import { randomUUID } from 'node:crypto';
import { requireRepoConfigKeptOut, restriction } from './restriction.js';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { expandHome } from '../expandHome.js';
import { chatStateFromMeta } from '../chatState.js';
import type { NewChatMeta } from '../meta.js';
import {
  chatInputToSendOptions,
  type SendInputOptions,
  type SpawnChatOptions,
} from '../sendOptions.js';
import type { ChatPart } from './context.js';
import { FolderNotFoundError, NoModelCatalogueError } from './errors.js';

export type ChatSpawnerHost = ChatPart<
  'chatEvents' | 'goals' | 'permissionMode' | 'intake',
  'defaultModel' | 'spawnDefaultModel' | 'generateChatId' | 'hostId' | 'folderAccount'
>;

/** The chat was made but its goal could not be set; `chatId` names the chat that exists. */
export class SpawnGoalError extends Error {
  constructor(
    readonly chatId: string,
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'SpawnGoalError';
  }
}

/** Makes a chat: its folder and model resolved here, its first turn started in the background. */
export class ChatSpawner {
  /** Seen spawn-request localIds → returned chatId, for spawn idempotency. */
  private readonly seenLocalIds = new Map<string, string>();

  constructor(private readonly host: ChatSpawnerHost) {}

  /**
   * Makes the chat, runs `beforeFirstTurn` on it, then starts its first turn, so that turn is told
   * what was set up (a goal) like any other. If `beforeFirstTurn` throws the chat stays made and no
   * first turn runs.
   */
  async spawn(
    req: SpawnChatOptions,
    beforeFirstTurn?: (chatId: string) => Promise<void>,
  ): Promise<string> {
    const created = await this.create(req);
    if (!created.fresh) {
      // A repeat is confirmed again: the first answer may never have reached the server.
      this.emitSpawned(created.chatId);
      this.host.emitState(created.chatId);
      return created.chatId;
    }
    const { chatId } = created;
    await beforeFirstTurn?.(chatId);
    if (req.prompt !== undefined && req.prompt.length > 0) {
      const localId = randomUUID();
      // Run in the background; failures surface as chat.error rather than rejecting the spawn (the chat exists either way).
      // Sent through the pump like any message, so the chat's notes ride with it and input arriving DURING it joins the turn (spec/04).
      const first: SendInputOptions =
        req.source === undefined
          ? {
              chatId,
              message: req.prompt,
              localId,
              ...(req.from !== undefined ? { from: req.from } : {}),
              ...(req.origin !== undefined ? { origin: req.origin } : {}),
            }
          : chatInputToSendOptions({
              type: 'chat.input',
              chatId,
              message: req.prompt,
              localId,
              source: req.source,
              ...(req.origin !== undefined ? { origin: req.origin } : {}),
            });
      // What starts a restricted chat is outside content's, whoever's name the message carries.
      if (this.host.chatState.require(chatId).restricted) first.restricted = true;
      void this.host.intake
        .sendInput(first)
        .catch((err: unknown) =>
          this.host.chatEvents.backgroundFailure(chatId, 'spawn-prompt run failed', err),
        );
    }
    return chatId;
  }

  /** `spawn` with `goal` armed first; a goal that cannot be set throws `SpawnGoalError`. */
  async spawnWithGoal(req: SpawnChatOptions, goal?: string): Promise<string> {
    return this.spawn(
      req,
      goal === undefined
        ? undefined
        : (chatId) =>
            this.host.goals.setProse(chatId, goal).catch((err: unknown) => {
              throw new SpawnGoalError(chatId, err);
            }),
    );
  }

  private async create(req: SpawnChatOptions): Promise<{ chatId: string; fresh: boolean }> {
    const { host } = this;
    // The "type a path" field (new chat, job editor) is typed the way a shell
    // accepts paths — `~/projects/x` — but `req.folder` never goes through a
    // shell, so expand it here before it reaches any fs call.
    const requestedFolder = expandHome(req.folder);
    if (!existsSync(requestedFolder) || !statSync(requestedFolder).isDirectory()) {
      throw new FolderNotFoundError(req.folder);
    }
    // Canonicalise the folder to its realpath. The Claude Agent SDK runs the
    // query with this path as `cwd` and encodes ITS realpath into the
    // `~/.claude/projects/<encoded>` transcript dir (e.g. macOS `/tmp` →
    // `/private/tmp`). The host's HistoryReader encodes the STORED folder, so
    // unless we store the same canonical path, history/replay can't find the
    // transcript the real SDK just wrote. Resolving here keeps both in lockstep
    // (a no-op on Linux where there's no symlink divergence).
    const folder = realpathSync(requestedFolder);
    // Spawn-request idempotency on localId.
    if (req.localId !== undefined) {
      const existing = this.seenLocalIds.get(req.localId);
      if (existing !== undefined) {
        host.logger.info(
          { localId: req.localId, chatId: existing },
          'spawnChat: duplicate localId, returning existing chatId',
        );
        return { chatId: existing, fresh: false };
      }
    }
    const chatId = req.chatId ?? host.opts.generateChatId();
    const already = host.chatState.get(chatId);
    if (already) {
      // The server redelivers a chat.spawn_request (reconnect, retry) with the
      // same caller-allocated chatId and no localId. That is the same spawn,
      // not a clash: answer with the chat it already made. A different folder
      // is a real id collision and still refuses.
      if (req.chatId !== undefined && already.folder === folder) {
        host.logger.info({ chatId }, 'spawnChat: duplicate chatId, returning existing chat');
        return { chatId, fresh: false };
      }
      throw new Error(`spawnChat: chatId ${chatId} already exists`);
    }
    const now = host.now();
    // A spawn is always active: it exists to run, and archived means stopped
    // (spec/04 § Lifecycle). A job whose runs are background noise spawns them
    // HIDDEN instead (spec/08 ## Action), which keeps them out of the inbox
    // until one needs the user.
    const status = 'active';
    const archivedAt = null;
    const hidden = req.hidden === true;
    // spec/04 § Spawn — model is optional at every spawn site and resolves ON
    // THE HOST: the model named, else the account default mirrored here. A
    // host with neither refuses the spawn saying so.
    //
    // Nothing is written BACK from here. The resolved model used to be recorded
    // as the host's last-used, which made the next model-less spawn inherit
    // it — so the default drifted with whatever anyone last ran, and every
    // unattended job drifted with it.
    let model = req.model;
    if (host.opts.defaultModel) {
      const agentDefault =
        req.spawnedByChatId !== undefined ? host.opts.spawnDefaultModel?.() : undefined;
      model = req.model ?? agentDefault ?? host.opts.defaultModel();
      if (model === undefined) {
        throw new NoModelCatalogueError(host.opts.hostId);
      }
    }
    // spec/02 § Permission mode — a chat is STAMPED with a mode at creation and
    // keeps it. The stamp is the spawn request's mode where it named one (a job
    // decides its own), otherwise the host default in force right now. It is not
    // re-derived later: a chat created today under `auto` stays on `auto` when
    // the host default is raised tomorrow.
    // A chat started by a restricted one, or during a restricted turn, is restricted too.
    const parentId = req.subagent?.parentChatId ?? req.spawnedByChatId;
    const restricted =
      req.restricted === true ||
      (parentId !== undefined && host.permissionMode.restrictedNow(parentId));
    if (restricted) requireRepoConfigKeptOut(model);
    const asked = req.permissionMode ?? host.permissionMode.defaultFor(model);
    const permissionMode = restricted ? restriction(asked).permissionMode : asked;
    // spec/10 § Folder accounts — the folder's account outranks one a spawn names.
    const preferredAccountId = host.opts.folderAccount?.(folder, model) ?? req.preferredAccountId;
    const meta: NewChatMeta = {
      chatId,
      folder,
      name: req.name ?? null,
      nextSeq: req.nextSeq ?? 0,
      pinned: false,
      pinnedAt: null,
      disabled: false,
      status,
      archivedAt,
      ...(hidden ? { hidden, hiddenAt: now } : {}),
      // Persisted so the chat is still on this model after a host restart
      // (spec/04 § Model) — rehydrated by `chatStateFromMeta`.
      ...(model !== undefined ? { model } : {}),
      permissionMode,
      ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
      ...(req.subagent ? { subagent: { ...req.subagent } } : {}),
      ...(req.spawnedByChatId !== undefined ? { spawnedByChatId: req.spawnedByChatId } : {}),
      ...(req.disabledTools?.length ? { disabledTools: req.disabledTools } : {}),
      ...(restricted ? { restricted: true as const } : {}),
      createdAt: now,
      updatedAt: now,
      lastUserActivity: now,
    };
    host.metaStore.write(meta);
    host.chatState.set(chatStateFromMeta(meta, now));
    if (restricted) host.permissionMode.startedByOutside(chatId);

    if (req.localId !== undefined) {
      this.seenLocalIds.set(req.localId, chatId);
    }

    this.emitSpawned(chatId, req.spawnedByChatId);
    // Emit initial chat.state so surfaces have full sidebar info immediately.
    host.emitState(chatId);

    return { chatId, fresh: true };
  }

  /** `chat.spawned` for a chat this host just made (or just made independent of its parent). */
  emitSpawned(chatId: string, parentChatId?: string): void {
    const { host } = this;
    const state = host.chatState.get(chatId)!;
    const parentName =
      parentChatId === undefined ? undefined : host.chatState.get(parentChatId)?.name;
    host.chatEvents.emit({
      type: 'chat.spawned',
      chatId,
      hostId: host.opts.hostId,
      folder: state.folder,
      ...(parentChatId !== undefined ? { parentChatId } : {}),
      ...(parentName ? { parentChatName: parentName } : {}),
      ...(state.subagent !== undefined ? { subagentOf: state.subagent.parentChatId } : {}),
      ...(state.model !== undefined ? { model: state.model } : {}),
    });
  }
}
