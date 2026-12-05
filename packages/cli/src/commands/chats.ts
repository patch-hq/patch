// `patch chats *` — primitives over the host's chats resource.
//
// Routes:
//   list      → GET /internal/chats (uds, account-wide)  | GET /api/chats (rest)
//   peek/history <id> → GET /internal/peek|history/:id (uds only; any host)
//   get <id>  → GET /chats/:id (uds) | GET /api/chats/:id (rest)
//   spawn     → POST /internal/spawn (uds) | POST /api/chats (rest)
//   send-to   → POST /internal/send-to (uds) | POST /api/chats/:id/send-to (rest)
//   stop      → POST /chats/:id/stop (uds) | POST /api/chats/:id/stop (rest)
//   resume-now → POST /chats/:id/resume-now (uds) | POST /api/chats/:id/resume-now (rest)
//   set-model → POST /chats/:id/model (uds) | POST /api/chats/:id/model (rest)
//   archive   → POST /chats/:id/archive (uds) | POST /api/chats/:id/archive (rest)
//   hide      → POST /api/chats/:id/hide, always through the server (the chat may be on another host)
//   pin       → POST /api/chats/:id/pin (rest)
//   rename    → POST /api/chats/:id/rename (rest)
//   move      → POST /api/chats/:id/move (rest — drafts a linked chat on the target host)
//
// All commands accept `--json`. Without `--json`, output is a small table.

import { resolve as resolvePath } from 'node:path';
import { loadHostNames, statusText } from './status-text.js';
import { Command } from 'commander';
import type { CommonOpts } from './_common.js';
import {
  emitJson,
  emitText,
  errorMessage,
  getTransport,
  parseBoolFlag,
  pickPath,
  run,
  setArchivedParam,
} from './_common.js';
import { resolveHost } from './hosts.js';
import { resolveChatId } from './chatId.js';

interface ChatSummary {
  chatId: string;
  hostId?: string;
  name?: string;
  folder?: string;
  status?: string;
  /** The chat's status as the server decided it (spec/12 § Chat status). */
  chatStatus?: { state: string; reason?: string };
  pinned?: boolean;
  lastUpdated?: number;
}

function requireCallerChat(cmd: string): string {
  const id = process.env['PATCH_CHAT_ID'];
  if (!id) {
    throw new Error(
      `${cmd} over the host socket needs PATCH_CHAT_ID (run it inside a chat), or sign in with patch auth login to use the server`,
    );
  }
  return id;
}

export function registerChatsCommands(program: Command): void {
  const chats = program.command('chats').description('Chat resource ops');

  chats
    .command('list')
    .description('List chats')
    .option('--json', 'JSON output')
    .option('--archived <mode>', "'only' | 'include'")
    .action(async (opts: CommonOpts & { archived?: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        // Over the host socket the account-wide listing (every host) is
        // /internal/chats, which needs the calling chat; bare /chats is this
        // host only. REST (/api/chats) is account-wide already.
        const params = new URLSearchParams();
        if (opts.archived !== undefined) setArchivedParam(params, t, opts.archived);
        // The host answers the account-wide list from the server with or
        // without a calling chat, so a plain terminal can list chats too.
        const caller = process.env['PATCH_CHAT_ID'];
        if (t.kind === 'uds' && caller) params.set('callerChatId', caller);
        const path = pickPath(t, '/internal/chats', '/api/chats');
        const qs = params.size > 0 ? `?${params.toString()}` : '';
        const res = await t.get<{ chats: ChatSummary[] }>(path + qs);
        if (opts.json) {
          emitJson(res);
          return;
        }
        if (res.chats.length === 0) {
          emitText('(no chats)');
          return;
        }
        const hostName = await loadHostNames(t, res.chats);
        for (const c of res.chats) {
          // H1-d4: print the FULL chatId (a truncated id is ambiguous and
          // rejected downstream as 'chat not found').
          emitText(
            `${c.chatId}  ${c.status ?? '?'}  ${statusText(c.chatStatus, hostName(c.hostId))}  ${c.folder ?? ''}  ${c.name ?? ''}${c.hostId ? `  [${c.hostId.slice(0, 8)}]` : ''}`,
          );
        }
      });
    });

  chats
    .command('peek <id>')
    .description(
      "A chat's status and its latest entries, from the server, on any host (images stripped)",
    )
    .option('--limit <n>', 'Events to return (default 50, max 200)')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { limit?: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        if (t.kind !== 'uds')
          throw new Error('chats peek needs the host socket (run it on a machine with a host)');
        const params = new URLSearchParams({ callerChatId: requireCallerChat('chats peek') });
        if (opts.limit !== undefined) params.set('limit', opts.limit);
        const res = await t.get<unknown>(
          `/internal/peek/${encodeURIComponent(await resolveChatId(t, rawId))}?${params.toString()}`,
        );
        emitJson(res);
      });
    });

  chats
    .command('history <id>')
    .description(
      "Paginated read of a chat's record, from the server, on any host (images stripped)",
    )
    .option('--from-seq <n>', 'Event sequence number to start from')
    .option('--limit <n>', 'Events to return (default 50, max 200)')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { fromSeq?: string; limit?: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        if (t.kind !== 'uds')
          throw new Error('chats history needs the host socket (run it on a machine with a host)');
        const params = new URLSearchParams({ callerChatId: requireCallerChat('chats history') });
        if (opts.fromSeq !== undefined) params.set('fromSeq', opts.fromSeq);
        if (opts.limit !== undefined) params.set('limit', opts.limit);
        const res = await t.get<unknown>(
          `/internal/history/${encodeURIComponent(await resolveChatId(t, rawId))}?${params.toString()}`,
        );
        emitJson(res);
      });
    });

  chats
    .command('get <id>')
    .description('Show one chat')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        // The host socket's /chats/:id knows only this host's chats, so over
        // it the chat is read from the account-wide listing.
        let res: unknown;
        if (t.kind === 'uds') {
          const params = new URLSearchParams({
            scope: 'all',
            callerChatId: requireCallerChat('chats get'),
          });
          const { chats } = await t.get<{ chats: ChatSummary[] }>(`/internal/chats?${params}`);
          res = chats.find((c) => c.chatId === id);
          if (!res) throw new Error(`no chat ${id} on this account`);
        } else {
          res = await t.get<unknown>(`/api/chats/${id}`);
        }
        if (opts.json) emitJson(res);
        else emitText(JSON.stringify(res, null, 2));
      });
    });

  chats
    .command('spawn [folder]')
    .description('Spawn a fresh chat in a folder')
    .option('--folder <folder>', 'Folder (alternative to positional arg)')
    .option('--prompt <prompt>', 'Initial user prompt')
    .option('--name <name>', 'Optional chat name')
    .option('--hidden', 'Start the chat in Hidden (host socket only)')
    .option('--model <model>', 'SDK model override (pass-through to host spawn)')
    .option(
      '--account <account>',
      'Stored account the chat starts on: id or label (label only on a machine with a host; REST needs the id)',
    )
    .option(
      '--dangerously-skip-permissions',
      'Run with permissionMode=bypassPermissions (pass-through to host spawn)',
    )
    .option('--json', 'JSON output')
    .action(
      async (
        folderArg: string | undefined,
        opts: CommonOpts & {
          folder?: string;
          prompt?: string;
          name?: string;
          model?: string;
          account?: string;
          hidden?: boolean;
          dangerouslySkipPermissions?: boolean;
        },
        cmd: Command,
      ) => {
        await run(opts, async () => {
          const rootOpts = cmd.parent?.parent?.opts() as { folder?: string } | undefined;
          const folderRaw = folderArg ?? opts.folder ?? rootOpts?.folder;
          if (!folderRaw)
            throw new Error('chats spawn: <folder> (positional or --folder) is required');
          // The host has no idea what the CLI's cwd is: resolve here so `.`
          // or a relative path means the caller's folder, not the host's `/`.
          const folder = resolvePath(folderRaw);
          // `--model` / `--dangerously-skip-permissions` are ALSO defined on the
          // root `patch` program (for the bare-`patch` TUI launch). Commander
          // binds a flag shared with an ancestor at the ANCESTOR level, so the
          // subcommand's own `opts.model` can be undefined even when the user
          // passed `--model` here. Resolve via optsWithGlobals() so we read the
          // value regardless of which command commander attached it to.
          const merged = cmd.optsWithGlobals() as {
            model?: string;
            dangerouslySkipPermissions?: boolean;
          };
          const t = getTransport(opts);
          const body: Record<string, unknown> = { folder };
          if (opts.prompt !== undefined) body['prompt'] = opts.prompt;
          if (opts.name !== undefined) body['name'] = opts.name;
          // Flag pass-through (spec/13): translate into the host spawn RPC's
          // SDK query() options.
          if (merged.model !== undefined) body['model'] = merged.model;
          if (merged.dangerouslySkipPermissions) body['permissionMode'] = 'bypassPermissions';
          if (t.kind === 'uds') {
            if (opts.account !== undefined) body['account'] = opts.account;
            if (opts.hidden) body['hidden'] = true;
            const res = await t.post<{ chatId: string }>('/internal/spawn', body);
            if (opts.json) emitJson(res);
            else emitText(`spawned ${res.chatId}`);
          } else {
            if (opts.hidden)
              throw new Error(
                'chats spawn --hidden needs the host socket; over REST, spawn then run `chats hide <id>`',
              );
            if (opts.account !== undefined) body['preferredAccountId'] = opts.account;
            const res = await t.post<{ chatId: string; status: string }>('/api/chats', body);
            if (opts.json) emitJson(res);
            else emitText(`spawned ${res.chatId} (${res.status})`);
          }
        });
      },
    );

  chats
    .command('send-to <id> [message]')
    .description('Deliver a user-turn into a chat on any host')
    .option('--message <message>', 'Message body (alternative to positional)')
    .option('--confirm-archived', 'The user agreed to wake the target chat although it is archived')
    .option('--json', 'JSON output')
    .action(
      async (
        rawId: string,
        positional: string | undefined,
        opts: CommonOpts & { message?: string; confirmArchived?: boolean },
      ) => {
        await run(opts, async () => {
          const message = positional ?? opts.message;
          if (!message) throw new Error('chats send-to: <message> or --message is required');
          const t = getTransport(opts);
          const caller = t.kind === 'uds' ? requireCallerChat('chats send-to') : undefined;
          const id = await resolveChatId(t, rawId);
          if (t.kind === 'uds') {
            // callerChatId lets the host relay to the owning host when the
            // chat is not here (patch_send_to does the same).
            const res = await t.post<{ ok: true; queued: boolean }>('/internal/send-to', {
              chatId: id,
              message,
              callerChatId: caller,
              ...(opts.confirmArchived ? { confirmArchived: true } : {}),
            });
            if (opts.json) emitJson(res);
            else emitText('queued');
          } else {
            const res = await t.post<{ ok: true; queued: boolean; localId: string }>(
              `/api/chats/${id}/send-to`,
              { message },
            );
            if (opts.json) emitJson(res);
            else emitText('queued');
          }
        });
      },
    );

  chats
    .command('stop <id>')
    .description('Stop a chat')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        if (t.kind === 'uds') {
          const res = await t.post<{ ok: true }>(`/chats/${id}/stop`);
          if (opts.json) emitJson(res);
          else emitText('stopped');
        } else {
          const res = await t.post<{ ok: true }>(`/api/chats/${id}/stop`);
          if (opts.json) emitJson(res);
          else emitText('stopped');
        }
      });
    });

  chats
    .command('resume-now <id>')
    .description('Stop waiting out a usage-limit pause and run the parked turn now')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        const path = pickPath(t, `/chats/${id}/resume-now`, `/api/chats/${id}/resume-now`);
        const res = await t.post<{ ok: true; resumed?: boolean }>(path);
        if (opts.json) emitJson(res);
        else emitText(res.resumed === false ? 'nothing parked' : 'resumed');
      });
    });

  chats
    .command('continue <id>')
    .description('Continue a chat whose turn was cut off, with one visible "Continue" message')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        const path = pickPath(t, `/chats/${id}/continue-turn`, `/api/chats/${id}/continue-turn`);
        const res = await t.post<{ ok: true; continued: boolean }>(path);
        if (opts.json) emitJson(res);
        else emitText(res.continued ? 'continued' : 'not interrupted');
      });
    });

  chats
    .command('archive <id>')
    .description('Archive a chat (or unarchive with --archived false)')
    .option('--archived <bool>', 'true|false', 'true')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { archived: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        const archived = parseBoolFlag('archived', opts.archived);
        // One backend (spec/17): archive is a host resource op. Local CLI
        // hits the host UDS route; remote goes through the server REST API.
        const path = pickPath(t, `/chats/${id}/archive`, `/api/chats/${id}/archive`);
        const res = await t.post<{ ok: true }>(path, { archived });
        if (opts.json) emitJson(res);
        else emitText(archived ? 'archived' : 'unarchived');
      });
    });

  chats
    .command('hide <id>')
    .description('Hide a chat from the active list (or show it again with --show)')
    .option('--show', 'Bring it back out of Hidden')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { show?: boolean }) => {
      await run(opts, async () => {
        // The server knows every host's chats and relays to the owner, as the web does.
        const t = getTransport({ ...opts, remote: true });
        const id = await resolveChatId(t, rawId);
        const hidden = opts.show !== true;
        const res = await t.post<{ ok: true }>(`/api/chats/${id}/hide`, { hidden });
        if (opts.json) emitJson(res);
        else emitText(hidden ? 'hidden' : 'shown');
      });
    });

  chats
    .command('set-model <id> <model>')
    .description("Change an existing chat's model; takes effect from its next turn")
    .option('--json', 'JSON output')
    .action(async (rawId: string, model: string, opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        const path = pickPath(t, `/chats/${id}/model`, `/api/chats/${id}/model`);
        const res = await t.post<{ ok: true }>(path, { model });
        if (opts.json) emitJson(res);
        else emitText(`model set to ${model}`);
      });
    });

  chats
    .command('disable <id>')
    .description(
      'Turn a special thread off (or on with --disabled false). Manager only — this is the "off" switch archive is refused for on those (spec/06 § Disabled).',
    )
    .option('--disabled <bool>', 'true|false', 'true')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { disabled: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        const id = await resolveChatId(t, rawId);
        const disabled = parseBoolFlag('disabled', opts.disabled);
        const path = pickPath(t, `/chats/${id}/disable`, `/api/chats/${id}/disable`);
        const res = await t.post<{ ok: true }>(path, { disabled });
        if (opts.json) emitJson(res);
        else emitText(disabled ? 'disabled' : 'enabled');
      });
    });

  chats
    .command('rename <id> [name]')
    .description('Rename a chat; omit the name to clear it back to the derived label')
    .option('--json', 'JSON output')
    .action(async (rawId: string, name: string | undefined, opts: CommonOpts) => {
      await run(opts, async () => {
        // Rename is a server REST op; force REST so it works from inside a chat too.
        const t = getTransport({ ...opts, remote: true });
        const id = await resolveChatId(t, rawId);
        const next = name === undefined || name.trim() === '' ? null : name;
        const res = await t.post<{ ok: true }>(`/api/chats/${id}/rename`, { name: next });
        if (opts.json) emitJson(res);
        else emitText(next === null ? 'name cleared' : `renamed to ${next}`);
      });
    });

  chats
    .command('move <id>')
    .description(
      'Start a new chat on another host, in --folder there, linked to this one; its drafted first message waits in New chat drafts to edit and send (spec/04 § Moving to another host)',
    )
    .requiredOption('--host <host>', 'The host to move it to: a host name or hostId prefix')
    .requiredOption('--folder <folder>', 'Absolute folder on that host')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { host: string; folder: string }) => {
      await run(opts, async () => {
        // The server drafts the linked chat, so this is REST even from the
        // host the chat is on. Nothing is copied; the old chat stays as it is.
        const hostId = await resolveHost(opts);
        const t = getTransport({ ...opts, remote: true });
        const id = await resolveChatId(t, rawId);
        const res = await t.post<{
          draft: {
            id: string;
            hostId: string;
            folder: string;
            text: string;
            continuedFrom: string;
          };
        }>(`/api/chats/${id}/move`, { hostId, folder: opts.folder });
        if (opts.json) emitJson(res);
        else
          emitText(
            [
              `Drafted a new chat on ${opts.host} in ${res.draft.folder}, continuing ${id}.`,
              'Read, edit and send its first message from New chat drafts in Patch:',
              '',
              res.draft.text,
            ].join('\n'),
          );
      });
    });

  chats
    .command('pin <id>')
    .description('Pin (or unpin with --pinned false) a chat')
    .option('--pinned <bool>', 'true|false', 'true')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { pinned: string }) => {
      await run(opts, async () => {
        // Pin is a server REST op; force REST so it works from inside a chat too.
        const t = getTransport({ ...opts, remote: true });
        const id = await resolveChatId(t, rawId);
        const pinned = parseBoolFlag('pinned', opts.pinned);
        const res = await t.post<{ ok: true }>(`/api/chats/${id}/pin`, { pinned });
        if (opts.json) emitJson(res);
        else emitText(pinned ? 'pinned' : 'unpinned');
      });
    });
}

// Re-export for tests that drive command bodies directly (without commander).
export const _internals = { errorMessage };
