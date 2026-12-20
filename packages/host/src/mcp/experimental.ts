import { z } from 'zod';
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

  server.registerTool(
    'patch_experimental_set',
    {
      _meta: { blurb: 'Turns one experimental feature on or off for you, account-wide.' },
      description:
        'Turn one experimental feature on or off for the user, account-wide, the same as its switch in Settings → Experimental features. Only change a switch the task needs, and tell the user you did. Returns the full list as patch_experimental_list does.',
      inputSchema: {
        feature: contract.ExperimentalFeatureSchema.describe(
          'The feature key from patch_experimental_list, e.g. experimentalViews.',
        ),
        enabled: z.boolean().describe('true to turn it on, false to turn it off.'),
      },
    },
    async ({ feature, enabled }) => run(contract.experimentalSet, { body: { feature, enabled } }),
  );
}
