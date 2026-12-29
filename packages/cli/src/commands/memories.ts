// `patch memories` — the account's Claude Code memories (spec/02 § Memories).
//
// One list for every host: a memory written on one host is on the others. They
// live on the server, so these go to the server wherever the CLI runs.

import { Command } from 'commander';
import type { MemoryList } from '@patch/wire';
import type { CommonOpts } from './_common.js';
import { confirmed, emitJson, emitText, getTransport, parseLimit, run } from './_common.js';

const server = (opts: CommonOpts) => getTransport({ ...opts, remote: true });

export function registerMemoriesCommands(program: Command): void {
  const memories = program.command('memories').description("The account's Claude Code memories");

  memories
    .command('list', { isDefault: true })
    .description('List memories, newest first')
    .option('--scope <scope>', "one project's key, or 'account' for the user's own")
    .option('--type <type>', 'user, feedback, project or reference')
    .option('--search <text>', 'in the name, description or body')
    .option('--limit <n>', 'how many (default 50)')
    .option('--json', 'JSON output')
    .action(
      async (
        opts: CommonOpts & { scope?: string; type?: string; search?: string; limit?: string },
      ) => {
        await run(opts, async () => {
          const params = new URLSearchParams();
          if (opts.scope !== undefined) params.set('scope', opts.scope);
          if (opts.type !== undefined) params.set('type', opts.type);
          if (opts.search !== undefined) params.set('q', opts.search);
          params.set('limit', String(opts.limit === undefined ? 50 : parseLimit(opts.limit)));
          const list = await server(opts).get<MemoryList>(`/api/memories?${params}`);
          if (opts.json) return emitJson(list);
          for (const m of list.entries) {
            emitText(`${m.id}  ${m.scope}  ${m.memoryType || '-'}  ${m.name || m.file}`);
          }
          emitText(`${list.entries.length} of ${list.total}`);
        });
      },
    );

  memories
    .command('remove <id>')
    .description('Delete one memory, on every host')
    .option('--yes', 'do it without asking')
    .option('--json', 'JSON output')
    .action(async (id: string, opts: CommonOpts & { yes?: boolean }) => {
      await run(opts, async () => {
        await confirmed(opts, () => `Delete memory ${id} from every host?`);
        emitJson(await server(opts).delete<unknown>(`/api/memories/${encodeURIComponent(id)}`));
      });
    });
}
