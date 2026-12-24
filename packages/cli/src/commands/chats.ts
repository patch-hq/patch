// `patch chats *` — primitives over the host's chats resource.
//
// Over the host socket these are control routes from @patch/wire/control; over REST, the
// server's /api/chats. hide, rename, pin and move are server operations and always use REST.
//
// All commands accept `--json`. Without `--json`, output is a small table.

import { resolve as resolvePath } from 'node:path';
import {
  chatArchive,
  chatContinueTurn,
  chatDisable,
  chatModel,
  chatResumeNow,
  chatStop,
  history,
  peek,
  sendTo,
  spawn,
} from '@patch/wire/control';
import { archiveConfirmation, type ArchiveCancelled } from '@patch/wire';
import { statusText } from './status-text.js';
import { Command } from 'commander';
import type { CommonOpts } from './_common.js';
import {
  emitJson,
  emitText,
  getTransport,
  listAccountChats,
  parseBoolFlag,
  requireCallerChat,
  run,
} from './_common.js';
import { resolveHost } from './hosts.js';
import { resolveChatId } from './chatId.js';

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
        const res = await listAccountChats(t, opts.archived);
        if (opts.json) {
          emitJson(res);
          return;
        }
        if (res.chats.length === 0) {
          emitText('(no chats)');
          return;
        }
        for (const c of res.chats) {
          // H1-d4: print the FULL chatId (a truncated id is ambiguous and
          // rejected downstream as 'chat not found').
          emitText(
            `${c.chatId}  ${c.status ?? '?'}  ${statusText(c.chatStatus)}  ${c.folder ?? ''}  ${c.name ?? ''}${c.hostId ? `  [${c.hostId.slice(0, 8)}]` : ''}`,
          );
        }
      });
    });

  chats
    .command('peek <id>')
    .description("A chat's status and its latest entries, from the server (images stripped)")
    .option('--limit <n>', 'Events to return (default 50, max 200)')
    .option('--json', 'JSON output')
    .action(async (rawId: string, opts: CommonOpts & { limit?: string }) => {
      await run(opts, async () => {
        const t = getTransport(opts);
        if (t.kind !== 'uds')
          throw new Error('chats peek needs the host socket (run it on a machine with a host)');
        const callerChatId = requireCallerChat('chats peek');
        const res = await t.call(peek, {
          params: { id: await resolveChatId(t, rawId) },
          query: { callerChatId, ...(opts.limit !== undefined ? { limit: opts.limit } : {}) },
        });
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
        const callerChatId = requireCallerChat('chats history');
        const res = await t.call(history, {
          params: { id: await resolveChatId(t, rawId) },
          query: {
            callerChatId,
            ...(opts.fromSeq !== undefined ? { fromSeq: Number(opts.fromSeq) } : {}),
            ...(opts.limit !== undefined ? { limit: Number(opts.limit) } : {}),
          },
        });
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
          requireCallerChat('chats get');
          const { chats } = await listAccountChats(t, 'include');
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
          // Flag pass-through (spec/13): translate into the host spawn RPC's
          // SDK query() options.
          const common = {
            folder,
            ...(opts.prompt !== undefined ? { prompt: opts.prompt } : {}),
            ...(opts.name !== undefined ? { name: opts.name } : {}),
            ...(merged.model !== undefined ? { model: merged.model } : {}),
            ...(merged.dangerouslySkipPermissions
              ? { permissionMode: 'bypassPermissions' as const }
              : {}),
          };
          if (t.kind === 'uds') {
            const res = await t.call(spawn, {
              body: {
                ...common,
                ...(opts.account !== undefined ? { account: opts.account } : {}),
                ...(opts.hidden ? { hidden: true } : {}),
              },
            });
            if (opts.json) emitJson(res);
            else emitText(`spawned ${res.chatId}`);
          } else {
            if (opts.hidden)
              throw new Error(
                'chats spawn --hidden needs the host socket; over REST, spawn then run `chats hide <id>`',
              );
            const body = {
              ...common,
              ...(opts.account !== undefined ? { preferredAccountId: opts.account } : {}),
            };
            const res = await t.post<{ chatId: string; status: string }>('/api/chats', body);
            if (opts.json) emitJson(res);
            else emitText(`spawned ${res.chatId} (${res.status})`);
          }
        });
      },
    );

  chats
    .command('send-to <id> [message]')
    .description('Deliver a user-turn into a chat')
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
          if (t.kind === 'uds') {
            const callerChatId = requireCallerChat('chats send-to');
            const id = await resolveChatId(t, rawId);
            // callerChatId lets the host relay to the owning host when the
            // chat is not here (patch_send_to does the same).
            const res = await t.call(sendTo, {
              body: {
                chatId: id,
                message,
                callerChatId,
                ...(opts.confirmArchived ? { confirmArchived: true } : {}),
              },
            });
            if (opts.json) emitJson(res);
            else emitText('queued');
          } else {
            const res = await t.post<{ ok: true; queued: boolean; localId: string }>(
              `/api/chats/${await resolveChatId(t, rawId)}/send-to`,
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
        const res =
          t.kind === 'uds'
            ? await t.call(chatStop, { params: { id } })
            : await t.post<{ ok: true }>(`/api/chats/${id}/stop`);
        if (opts.json) emitJson(res);
        else emitText('stopped');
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
        const res =
          t.kind === 'uds'
            ? await t.call(chatResumeNow, { params: { id } })
            : await t.post<{ ok: true; resumed?: boolean }>(`/api/chats/${id}/resume-now`);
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
        const res =
          t.kind === 'uds'
            ? await t.call(chatContinueTurn, { params: { id } })
            : await t.post<{ ok: true; continued: boolean }>(`/api/chats/${id}/continue-turn`);
        if (opts.json) emitJson(res);
        else emitText(res.continued ? 'continued' : 'not failed');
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
        const body = { archived };
        const res = (
          t.kind === 'uds'
            ? await t.call(chatArchive, { params: { id }, body })
            : await t.post(`/api/chats/${id}/archive`, body)
        ) as { cancelled?: ArchiveCancelled };
        if (opts.json) emitJson(res);
        else emitText(archived ? archiveConfirmation(res.cancelled) : 'unarchived');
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
        const res =
          t.kind === 'uds'
            ? await t.call(chatModel, { params: { id }, body: { model } })
            : await t.post<{ ok: true; queued?: boolean }>(`/api/chats/${id}/model`, { model });
        if (opts.json) emitJson(res);
        else if (res.queued)
          emitText(
            `its computer is away; the model is set to ${model} when it is back, if it has it`,
          );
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
        const res =
          t.kind === 'uds'
            ? await t.call(chatDisable, { params: { id }, body: { disabled } })
            : await t.post<{ ok: true }>(`/api/chats/${id}/disable`, { disabled });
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
