// What the host owns, and the order it lets go (spec/02 § Restarting the host).
//
// A service registers its dispose with `own` where it is built, naming the
// stage it belongs to. `close` runs the stages in order; the disposers inside a
// stage run together, each with its own budget (shutdownSteps.ts), and the next
// stage starts when the slowest of them is done or abandoned. The stage is the
// dependency: whatever uses a service closes in an earlier stage than the
// service itself.

import { runShutdownSteps, type StepReport } from './shutdownSteps.js';

/**
 * Closing order:
 *  - work: timers, watchers and in-flight work with no dependents.
 *  - edges: what serves people and runners, and so calls into the engines
 *    (terminals, the audio server, voice tools, account sign-ins).
 *  - engines: speech and voice engines the edges call into.
 *  - transport: the server link and the control socket, last so the server
 *    hears everything above finish.
 */
export const LIFECYCLE_STAGES = ['work', 'edges', 'engines', 'transport'] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export interface HostLifecycle {
  /** Register `dispose` under `name` in `stage`. Call where the service is built. */
  own(name: string, stage: LifecycleStage, dispose: () => Promise<unknown> | unknown): void;
  /** Close everything registered, stage by stage. Later calls share the first. */
  close(): Promise<void>;
}

export function createLifecycle(opts: {
  log?: (report: StepReport) => void;
  budgetMs?: number;
}): HostLifecycle {
  const owned = new Map<LifecycleStage, { name: string; run: () => Promise<unknown> | unknown }[]>(
    LIFECYCLE_STAGES.map((s) => [s, []]),
  );
  let closing: Promise<void> | undefined;
  return {
    own(name, stage, dispose) {
      if (closing !== undefined) throw new Error(`lifecycle: ${name} registered after close`);
      const steps = owned.get(stage);
      if (steps === undefined) throw new Error(`lifecycle: unknown stage ${stage}`);
      steps.push({ name, run: dispose });
    },
    close() {
      closing ??= (async () => {
        for (const stage of LIFECYCLE_STAGES) {
          await runShutdownSteps(owned.get(stage) ?? [], opts);
        }
      })();
      return closing;
    },
  };
}
