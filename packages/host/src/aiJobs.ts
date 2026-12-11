import { strictnessFromSetting } from '@patch/wire';
import type { Logger } from 'pino';
import type { HostSettings } from './hostSettings.js';
import type { AccountService } from './providerAdapters.js';
import { type SdkBackend } from './sdkBackend.js';
import { makeGoalDrafter } from './goalDraft.js';
import { makeTitleGenerator } from './titleGen.js';
import { meteredBackend } from './autoJobUsage.js';
import { makeGoalEvaluator } from './goalEvaluator.js';
import { makeToolRunSummarizer } from './toolRunGen.js';
import { makeBranchSendBackSummarizer } from './branchSendBackGen.js';
import { makeRecurrenceTranslator } from './recurrenceTranslate.js';
import { makeLinkSummariser } from './linkSummary.js';

// The host's own one-shot AI jobs: a chat's title, goal check and draft, tool-run and send-back
// labels, a recurrence read from words, a link summary. Each runs on a cheap model through the
// account gate, and the metered ones count against what AI jobs have used.

export interface AiJobsDeps {
  logger: Logger;
  settings: Pick<HostSettings, 'smallJobModels' | 'goalGuidance' | 'goalModel' | 'goalStringency'>;
  sdkBackend: SdkBackend;
  /** The backend that routes a chat to its own provider. */
  routedBackend: SdkBackend;
  accountService: Pick<AccountService, 'resolveCredential'>;
  autoJobLog: Parameters<typeof meteredBackend>[2];
  runOnAccountWithCredit: Parameters<typeof makeToolRunSummarizer>[0]['runOnAccountWithCredit'];
  /** The shared `backgroundAccount` (spec/10 § Choosing an account). */
  runOnBackgroundAccount: Parameters<typeof makeTitleGenerator>[0]['runOnAccountWithCredit'];
}

export function createAiJobs(d: AiJobsDeps) {
  const { logger, settings, sdkBackend, routedBackend } = d;
  const smallJobModels = (): HostSettings['smallJobModels'] => settings.smallJobModels;
  const metered = (backend: SdkBackend, job: Parameters<typeof meteredBackend>[1]): SdkBackend =>
    meteredBackend(backend, job, d.autoJobLog);
  // A Codex or endpoint chat is judged and titled on its own model.
  const own = (job: Parameters<typeof meteredBackend>[1]) => ({
    sdkBackend: metered(routedBackend, job),
    resolveOAuth: d.accountService.resolveCredential,
  });
  const onAccount = d.runOnAccountWithCredit;
  return {
    translateRecurrenceRule: makeRecurrenceTranslator({
      sdkBackend,
      runOnAccountWithCredit: onAccount,
      smallJobModels,
      logger,
    }),
    summariseLink: makeLinkSummariser({
      sdkBackend,
      runOnAccountWithCredit: onAccount,
      smallJobModels,
    }),
    generateTitle: makeTitleGenerator({
      sdkBackend: metered(sdkBackend, 'title'),
      runOnAccountWithCredit: d.runOnBackgroundAccount,
      smallJobModels,
      codex: own('title'),
      endpoint: own('title'),
      logger,
    }),
    evaluateGoal: makeGoalEvaluator({
      ...own('goalCheck'),
      settings: () => ({
        guidance: settings.goalGuidance,
        model: settings.goalModel,
      }),
      logger,
    }),
    goalStrictness: () => strictnessFromSetting(settings.goalStringency),
    draftGoal: makeGoalDrafter({
      sdkBackend,
      runOnAccountWithCredit: d.runOnBackgroundAccount,
      smallJobModels,
      codex: { sdkBackend: routedBackend, resolveOAuth: d.accountService.resolveCredential },
      endpoint: { sdkBackend: routedBackend, resolveOAuth: d.accountService.resolveCredential },
      logger,
    }),
    summarizeToolRun: makeToolRunSummarizer({
      sdkBackend: metered(sdkBackend, 'toolRunLabels'),
      runOnAccountWithCredit: onAccount,
      smallJobModels,
      logger,
    }),
    summarizeBranchSendBack: makeBranchSendBackSummarizer({
      sdkBackend: metered(sdkBackend, 'sendBackSummary'),
      runOnAccountWithCredit: onAccount,
      smallJobModels,
      logger,
    }),
  };
}
