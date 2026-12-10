import type { JoinRelay, JoinStage, relayFetch } from './join.js';
import type { ServiceOps } from './service/index.js';

export interface InstallerIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Ask the user a question. Absent in non-interactive runs. */
  ask?: (question: string) => Promise<string>;
}

export interface InstallerContext {
  /** The unpacked artifact directory (where this program lives). */
  artifactDir: string;
  env: NodeJS.ProcessEnv;
  argv: string[];
  io: InstallerIo;
  platform: NodeJS.Platform;
  arch: string;
  uid: number;
  fetchImpl?: typeof fetch;
  /** Service-manager override — test hook, so a unit test registers nothing. */
  serviceOps?: ServiceOps;
  /** Sandbox-provisioning override — test hook, so a unit test installs no packages on the host running the suite. */
  provisionSandbox?: (platform: NodeJS.Platform, io: { out(line: string): void }) => Promise<void>;
  /** Self-check override — test hook, so a unit test does not need a runnable bundle. */
  selfCheck?: (installDir: string) => Promise<void>;
  /** Delay between service-state polls — test hook, so a dead service does not make a unit test wait ~20s. */
  runStatePollMs?: number;
  /** Set by a `--join` run: the relay this host reaches its server through, and the loopback port it dials. */
  relay?: JoinRelay & { port: number };
  /** Told when the install reaches a stage a surface shows (spec/10 § Host registration). */
  onStage?: (stage: JoinStage, extra?: Record<string, unknown>) => void;
  /** Relay session override for `--join` — test hook. */
  relayConnect?: Parameters<typeof relayFetch>[1];
}

export interface InstallResult {
  code: number;
}
