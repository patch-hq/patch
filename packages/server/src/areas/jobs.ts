import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { Cron } from 'croner';
import { strictnessFromSetting } from '@patch/wire';
import type { BuildOptions } from '../app.js';
import { turnPhase } from '../chat-status.js';
import { HookRunner } from '../hooks/runner.js';
import { registerHookRoutes } from '../hooks/routes.js';
import { HookStore } from '../hooks/store.js';
import type { HooksInterface } from '../hooks/types.js';
import { attachJobsRpcBridge } from '../jobs/rpc-bridge.js';
import { describeFailure, JobAlerts } from '../jobs/alerts.js';
import { CronScheduler } from '../jobs/cron.js';
import { JobDispatcher } from '../jobs/dispatcher.js';
import { withSubscriptionJobs } from '../jobs/legacy-subscription-jobs.js';
import { HostWaker } from '../jobs/host-wake.js';
import { hostOutageNotices } from '../jobs/late-fire.js';
import { JobLogs } from '../jobs/logs.js';
import { nextOccurrence, RecurrenceScheduler } from '../jobs/recurrence.js';
import { registerJobRoutes } from '../jobs/routes.js';
import { JobStore } from '../jobs/store.js';
import type { JobsInterface } from '../jobs/types.js';
import type { AddressBook } from '../jobs/webhook/addresses.js';
import { SubscriptionDelivery } from '../jobs/webhook/delivery.js';
import { registerWebhookRoutes } from '../jobs/webhook/ingress.js';
import { AccessStore } from '../jobs/webhook/access.js';
import { RequestLog } from '../jobs/webhook/requests.js';
import { registerWebhookManagementRoutes } from '../jobs/webhook/routes.js';
import { attachWebhooksRpcBridge } from '../jobs/webhook/rpc-bridge.js';
import { WebhookService } from '../jobs/webhook/service.js';
import { registerJobsDiagRoutes } from '../dev-diag.js';
import { accountZone, DEFAULT_SETTINGS } from '../settings.js';
import { promptTextFrom } from '../prompt-text.js';
import type { SharedSettingsService } from '../shared-settings.js';
import type { WsHub } from '../ws-hub.js';
import type { CoreArea } from './core.js';
import { holdJobChats } from './job-chats.js';
import type { NotificationsArea } from './notifications.js';

/**
 * The job store, opened early because a chat's completion notice asks it
 * whether the job behind the chat has silenced it. The scheduling half is
 * `buildJobsArea`.
 */
export function openJobStore(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  settings: SharedSettingsService,
): JobsInterface & AddressBook {
  if (opts.jobsStore) return opts.jobsStore;
  const store = new JobStore({
    dataDir: core.accountDir,
    logger: core.log.child({ component: 'job-store' }),
    // Tests pass a registry rather than a data dir and must not accumulate fs watchers.
    watch: opts.jobsWatch ?? opts.dataDir !== undefined,
    // A job saved with the old single goal is read in under the account's goal strictness.
    goalStrictness: () => strictnessFromSetting(settings.current().goalStringency),
  });
  app.addHook('onClose', async () => store.close());
  return store;
}

export interface JobsArea {
  jobDispatcher: JobDispatcher;
  cronScheduler: CronScheduler;
  recurrenceScheduler: RecurrenceScheduler;
  hooks: HooksInterface;
  hookRunner: HookRunner;
}

/** Automations: the schedulers that fire jobs, the dispatcher that runs them on hosts, their routes, and message hooks. */
export function buildJobsArea(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
  deps: {
    jobs: JobsInterface & AddressBook;
    settings: SharedSettingsService;
    notifications: NotificationsArea;
    hub: WsHub;
  },
): JobsArea {
  const {
    log,
    registry,
    accountDir,
    secret,
    idGenerator,
    notificationLog,
    jobChatLinks,
    chatState,
    hostLink,
  } = core;
  const { jobs, settings, notifications, hub } = deps;
  // The catalogue text the jobs write, read at each send so a Settings edit reaches the next fire.
  const promptText = promptTextFrom(() => settings.current().promptOverrides);

  const jobAlerts = new JobAlerts(
    accountDir,
    (jobId) => jobs.get(jobId)?.name ?? null,
    log.child({ component: 'job-alerts' }),
  );
  const jobLogs = new JobLogs(accountDir, {
    onRun: (entry) => {
      if (jobAlerts.onRun(entry)) {
        // The sidebar banner is also a bell entry, linking the job and the run.
        const status = entry.status === 'gate-error' ? 'gate-error' : 'dispatch-error';
        const name = jobs.get(entry.jobId)?.name ?? entry.jobId;
        notificationLog.add({
          message: `${name}: ${describeFailure(status, entry.error ?? '').reason}`,
          importance: 'normal',
          jobId: entry.jobId,
          runTs: entry.ts,
        });
      }
    },
  });
  const outageNotices = hostOutageNotices(notificationLog);
  const jobDispatcher = new JobDispatcher({
    dataDir: accountDir,
    hostLink,
    logger: log.child({ component: 'job-dispatcher' }),
    logs: jobLogs,
    // A host that is down or asleep is announced once a fire waiting on it is 10 minutes late, and again when it is back.
    onLate: outageNotices.onLate,
    onHostBack: outageNotices.onHostBack,
    timeZone: () => accountZone(settings.current()),
    // `ensure` actions spawn or message by whether their persistent chat is in the mirror.
    chatExists: (chatId) => chatState.held(chatId) !== undefined,
    // A `message` action's host is the one its target chat lives on.
    chatHost: (chatId) => chatState.held(chatId)?.hostId ?? null,
    chatModel: (chatId) => chatState.held(chatId)?.model ?? null,
    // After a restart the mirror is empty until each host re-announces its chats: a miss before that is "unknown", not "missing".
    hostReported: (hostId) => chatState.hasSynced(hostId),
    hostTakesPayload: (hostId) => hub.takesScriptPayload(hostId),
    // The concurrency gate holds a slot until its chat stops working.
    chatPhase: (chatId) => turnPhase(chatState.held(chatId)?.chatStatus) ?? null,
    // Recorded when a `spawn` allocates its chatId, so the sidebar can tag the chat before the host confirms.
    chatLinks: jobChatLinks,
    // Read per fire so a change in Settings reaches the next one.
    defaultModel: () => settings.current().jobDefaultModel ?? DEFAULT_SETTINGS.jobDefaultModel,
    promptText,
    autonomyPrompt: () => promptText('job.autonomy'),
    // Retires a one-off job once a fire settles ok.
    jobs,
  });
  const cronScheduler = new CronScheduler({
    jobs,
    dispatcher: jobDispatcher,
    logs: jobLogs,
    logger: log.child({ component: 'cron-scheduler' }),
  });
  cronScheduler.start();
  // Jobs with `wakeHost` get their macOS host woken ahead of each fire; a host that cannot is reported.
  const hostWaker = new HostWaker({
    jobs,
    hostLink,
    logger: log.child({ component: 'host-waker' }),
    nextRun: (jobId) => cronScheduler.nextRun(jobId),
    hostFor: (job) =>
      job.action.type === 'message'
        ? (chatState.held(job.action.chatId)?.hostId ?? null)
        : job.action.hostId,
    onFailure: ({ job, hostId, error }) => {
      void notifications.router
        .route({
          type: 'notify',
          chatId: `job_${job.id}`,
          message: `${job.name}: host ${hostId ?? 'unknown'} could not schedule its wake — ${error}`,
          priority: 'normal',
        })
        .catch((err: unknown) => {
          log.warn({ err: (err as Error).message }, 'wake-failure notify failed');
        });
    },
  });
  hostWaker.start();
  // A subscription goes with its chat.
  const unwatchSections = chatState.onSectionsMoved((moved) => {
    for (const row of moved) {
      if (row.status === 'archived' || row.status === 'deleted') {
        jobs.subscriptions.chatEnded(row.chatId, row.status);
      }
    }
  });
  const unholdJobChats = holdJobChats({
    chatState,
    roster: core.store.roster,
    jobs,
    logger: log.child({ component: 'job-chats' }),
  });
  const recurrenceScheduler = new RecurrenceScheduler({
    jobs,
    dispatcher: jobDispatcher,
    logs: jobLogs,
    logger: log.child({ component: 'recurrence-scheduler' }),
  });
  recurrenceScheduler.start();

  // Lets the e2e fire a cron job's action synchronously through the real scheduler path.
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env['PATCH_JOBS_DIAG'] === '1' &&
    secret !== undefined
  ) {
    registerJobsDiagRoutes(app, {
      logger: log.child({ component: 'jobs-diag' }),
      cronScheduler,
      internalToken: secret,
    });
  }

  // Installed hosts and apps still see a chat's subscriptions as jobs.
  const legacyJobs = withSubscriptionJobs(jobs);
  // The host's RemoteJobsStore RPC.
  const detachJobsBridge = attachJobsRpcBridge({
    link: hostLink,
    jobs: legacyJobs,
    logs: jobLogs,
    logger: log.child({ component: 'jobs-rpc-bridge' }),
  });

  registerJobRoutes(app, {
    logger: log.child({ component: 'jobs-routes' }),
    registry,
    jobs: legacyJobs,
    addresses: jobs,
    chatState,
    jobLogs,
    jobAlerts,
    jobCounts: (jobId) => jobDispatcher.counts(jobId),
    nextFires: (job) => {
      const t = job.trigger;
      if (t.type === 'cron') {
        const next = cronScheduler.nextRun(job.id);
        if (!next) return [null, null];
        const after = new Cron(t.expression, {
          timezone: t.timezone ?? 'UTC',
          domAndDow: true,
        }).nextRuns(1, next)[0];
        return [next, after ?? null];
      }
      if (t.type === 'recurrence') {
        const next = nextOccurrence(t.rrule, t.timezone, new Date());
        return [next, next ? nextOccurrence(t.rrule, t.timezone, next) : null];
      }
      return [null, null];
    },
    dispatcher: jobDispatcher,
    hostLink,
    idGenerator,
    ...(opts.recurrenceTranslateTimeoutMs !== undefined
      ? { recurrenceTranslateTimeoutMs: opts.recurrenceTranslateTimeoutMs }
      : {}),
  });
  // The request log, the chat access list, and what manages them (spec/08 § Request log … § Chat access).
  const requestLog = new RequestLog(
    accountDir,
    log.child({ component: 'webhook-requests' }),
    undefined,
    opts.webhookRequestRetentionDays ?? 30,
  );
  requestLog.start();
  const access = new AccessStore(accountDir);
  const webhookService = new WebhookService({
    jobs,
    requests: requestLog,
    access,
    last: (addressId) => jobLogs.readLast(addressId),
    // The chat hears it as it hears a subscription's own message: an input to its host, held while the host is away.
    notifyChat: (chatId, text) => {
      void chatState.open(chatId).then((chat) => {
        if (!chat) {
          log.error({ chatId, text }, 'webhooks: could not tell a chat, its host is not known');
          return;
        }
        hostLink.sendTo(chat.hostId, 'webhooks-notice', {
          type: 'chat.input',
          chatId,
          message: text,
          localId: `webhook-note-${idGenerator()}`,
          origin: 'machine',
        });
      });
    },
  });
  const delivery = new SubscriptionDelivery({
    dir: join(accountDir, 'subscription-outbox'),
    hostLink,
    logger: log.child({ component: 'subscription-delivery' }),
    chatHost: (chatId) => chatState.held(chatId)?.hostId ?? null,
    timeZone: () => accountZone(settings.current()),
  });
  registerWebhookRoutes(app, {
    jobs,
    dispatcher: jobDispatcher,
    delivery,
    access,
    logs: jobLogs,
    requests: requestLog,
    logger: log.child({ component: 'webhooks' }),
  });
  registerWebhookManagementRoutes(app, { registry, service: webhookService, jobs });
  // A chat's webhook tools.
  const detachWebhooksBridge = attachWebhooksRpcBridge({
    link: hostLink,
    service: webhookService,
    jobs,
    logger: log.child({ component: 'webhooks-rpc-bridge' }),
  });

  const hooks =
    opts.hooksStore ??
    new HookStore({
      dataDir: accountDir,
      logger: log.child({ component: 'hook-store' }),
      watch: opts.hooksWatch ?? opts.dataDir !== undefined,
    });
  const hookRunner = new HookRunner({
    hooks,
    hostLink,
    logger: log.child({ component: 'hook-runner' }),
    idGenerator,
  });
  registerHookRoutes(app, {
    logger: log.child({ component: 'hooks-routes' }),
    registry,
    hooks,
    roster: core.store.roster,
    runner: hookRunner,
  });

  app.addHook('onClose', async () => {
    unwatchSections();
    unholdJobChats();
    hostWaker.stop();
    delivery.close();
    cronScheduler.stop();
    recurrenceScheduler.stop();
    jobDispatcher.close();
    detachJobsBridge();
    detachWebhooksBridge();
    requestLog.stop();
    if (hooks instanceof HookStore) await hooks.close();
  });

  return { jobDispatcher, cronScheduler, recurrenceScheduler, hooks, hookRunner };
}
