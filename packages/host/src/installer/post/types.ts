import type { SandboxProvisioner } from '../sandbox.js';
import type { InstallerIo } from '../types.js';

export interface PostContext {
  io: Pick<InstallerIo, 'out'>;
  home: string;
  patchHome: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** The version folder `current` names. */
  installDir: string;
  /** The runtime the `patch` launcher runs. */
  stableNode: string;
  /** Task ids not to run (the first install provisions the agent's sandbox before it starts, and stops if it cannot). */
  skip?: readonly string[];
  provisionSandbox?: SandboxProvisioner;
}

export interface PostTask {
  id: string;
  /** Throws, with the reason in words, when it did not work. */
  run(ctx: PostContext): Promise<void>;
}
