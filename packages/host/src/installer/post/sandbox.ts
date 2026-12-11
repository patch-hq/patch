import { provisionSandbox, SandboxProvisionError } from '../sandbox.js';
import type { PostTask } from './types.js';

/** Makes sure the agent sandbox works. Where it cannot, the reason and the commands that fix it are the failure. */
export const sandboxTask: PostTask = {
  id: 'sandbox',
  async run({ platform, io, provisionSandbox: provision }) {
    try {
      await (provision ?? provisionSandbox)(platform, io);
    } catch (err) {
      if (!(err instanceof SandboxProvisionError)) throw err;
      throw new Error([err.message, ...err.remedy].join('\n  '));
    }
  },
};
