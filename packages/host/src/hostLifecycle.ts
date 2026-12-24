// What the host owns and the order it lets go: `own` registers a dispose in a stage, `close` runs stages in order, disposers within a stage together.

import { runShutdownSteps, type StepReport } from './shutdownSteps.js';

/** Closing order: work, edges (serve people, call into engines), engines, transport (last, so the server hears the rest finish). */
export const LIFECYCLE_STAGES = ['work', 'edges', 'engines', 'transport'] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];

export interface HostLifecycle {
  /** Register `dispose` under `name` in `stage`. Call where the service is built. */
  own(name: string, stage: LifecycleStage, dispose: () => Promise<unknown> | unknown): void;
  /** Close everything registered, stage by stage. Later calls share the first. Resolves to whether every step closed: none failed, none was abandoned. */
  close(): Promise<boolean>;
}

export function createLifecycle(opts: {
  log?: (report: StepReport) => void;
  budgetMs?: number;
}): HostLifecycle {
  const owned = new Map<LifecycleStage, { name: string; run: () => Promise<unknown> | unknown }[]>(
    LIFECYCLE_STAGES.map((s) => [s, []]),
  );
  let closing: Promise<boolean> | undefined;
  return {
    own(name, stage, dispose) {
      if (closing !== undefined) throw new Error(`lifecycle: ${name} registered after close`);
      const steps = owned.get(stage);
      if (steps === undefined) throw new Error(`lifecycle: unknown stage ${stage}`);
      steps.push({ name, run: dispose });
    },
    close() {
      closing ??= (async () => {
        let clean = true;
        for (const stage of LIFECYCLE_STAGES) {
          const reports = await runShutdownSteps(owned.get(stage) ?? [], opts);
          if (reports.some((r) => r.overran || r.error !== undefined)) clean = false;
        }
        return clean;
      })();
      return closing;
    },
  };
}
