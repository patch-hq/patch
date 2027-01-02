// `patch apps *`: the apps outside Patch that tie items of their own to chats (spec/01 § App items).

import { Command } from 'commander';
import type { ConnectedApp } from '@patch/wire';
import type { CommonOpts } from './_common.js';
import { confirmed, emitJson, emitText, getTransport, run } from './_common.js';

export function registerAppsCommands(program: Command): void {
  const apps = program
    .command('apps')
    .description('Connected apps, which tie their own items to chats');

  apps
    .command('list')
    .description('List the connected apps')
    .option('--json', 'JSON output')
    .action(async (opts: CommonOpts) => {
      await run(opts, async () => {
        const t = getTransport({ ...opts, remote: true });
        const res = await t.get<{ apps: ConnectedApp[] }>('/api/apps');
        if (opts.json) return emitJson(res);
        if (res.apps.length === 0) return emitText('(no connected apps)');
        for (const a of res.apps) {
          const speaks = a.sendsAsUser === true ? '  sends as you' : '';
          const starts = a.startsChats === true ? '  starts chats' : '';
          const reads = a.usesA2a === true ? '  reads over A2A' : '';
          emitText(
            `${a.id}  ${a.name}  ${a.items} item${a.items === 1 ? '' : 's'}${speaks}${starts}${reads}`,
          );
          if (a.updateError !== undefined) emitText(`  last update failed: ${a.updateError}`);
        }
      });
    });

  apps
    .command('connect <name>')
    .description('Connect an app and print its key, which is shown only this once')
    .option('--update-url <url>', 'where Patch tells the app that an item changed')
    .option('--sends-as-user', 'let the app send messages as your own')
    .option('--starts-chats', 'let the app start chats on your computers')
    .option('--uses-a2a', 'let the app read its chats over A2A')
    .option('--json', 'JSON output')
    .action(
      async (
        name: string,
        opts: CommonOpts & {
          updateUrl?: string;
          sendsAsUser?: boolean;
          startsChats?: boolean;
          usesA2a?: boolean;
        },
      ) => {
        await run(opts, async () => {
          const t = getTransport({ ...opts, remote: true });
          const { updateUrl, sendsAsUser, startsChats, usesA2a } = opts;
          const res = await t.post<{ app: ConnectedApp; key: string }>('/api/apps', {
            name,
            ...(updateUrl === undefined ? {} : { updateUrl }),
            ...(sendsAsUser === true ? { sendsAsUser } : {}),
            ...(startsChats === true ? { startsChats } : {}),
            ...(usesA2a === true ? { usesA2a } : {}),
          });
          if (opts.json) emitJson(res);
          else emitText(res.key);
        });
      },
    );

  apps
    .command('remove <id>')
    .description('Remove an app: its key stops working and its items are forgotten')
    .option('--yes', 'do it without asking')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts & { yes?: boolean }) => {
      await run(opts, async () => {
        await confirmed(opts, () => `Remove the connected app ${id}? Its key stops working.`);
        const t = getTransport({ ...opts, remote: true });
        await t.delete<void>(`/api/apps/${encodeURIComponent(id)}`);
        if (opts.json) emitJson({ ok: true });
        else emitText('removed');
      });
    });
}
