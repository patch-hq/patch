import * as contract from '@patch/wire/control';
import type { ToolCtx } from './ctx.js';

export function registerExperimental(ctx: ToolCtx): void {
  const { server, run } = ctx;

  server.registerTool(
    'patch_experimental_list',
    {
      _meta: { blurb: 'Lists the experimental features and whether each is on.' },
      description:
        'List the features behind Settings → Experimental features, each as { key, label, description, enabled }. They are off until switched on, account-wide. Use it to see whether a feature you built or need (a View, phone control) is on.',
      inputSchema: {},
    },
    async () => run(contract.experimentalList, {}),
  );
}
