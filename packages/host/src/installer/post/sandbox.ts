import { SandboxProvisionError } from '@patch/wire/user-namespaces';
import { provisionSandbox } from '../sandbox.js';
import type { PostTask } from './types.js';

/** Makes sure a sandbox works. Where it cannot, the reason and the commands that fix it are the failure. */
const sandboxTask = (id: string, which: 'agent' | 'browser'): PostTask => ({
  id,
  async run(ctx) {
    try {
      await (ctx.provisionSandbox ?? provisionSandbox)(which, ctx);
    } catch (err) {
      if (!(err instanceof SandboxProvisionError)) throw err;
      throw new Error([err.message, ...err.remedy].join('\n  '));
    }
  },
});

export const agentSandboxTask = sandboxTask('sandbox', 'agent');
export const browserSandboxTask = sandboxTask('browser-sandbox', 'browser');
