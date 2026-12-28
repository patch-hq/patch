import type { FastifyInstance } from 'fastify';
import { Cron } from 'croner';
import type { BuildOptions } from '../app.js';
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
import { hostOutageNotices } from '../jobs/host-outage.js';
import { JobLogs } from '../jobs/logs.js';
import { nextOccurrence, RecurrenceScheduler } from '../jobs/recurrence.js';
import { registerJobRoutes } from '../jobs/routes.js';
import { JobStore } from '../jobs/store.js';
import type { JobsInterface } from '../jobs/types.js';
import type { AddressBook } from '../jobs/webhook/addresses.js';
import { importWebhookOutbox } from '../jobs/legacy-import.js';
import { SubscriptionDelivery } from '../jobs/webhook/delivery.js';
import { registerWebhookRoutes } from '../jobs/webhook/ingress.js';
import { RequestLog } from '../jobs/webhook/requests.js';
import { registerWebhookManagementRoutes } from '../jobs/webhook/routes.js';
import { attachWebhooksRpcBridge } from '../jobs/webhook/rpc-bridge.js';
import { WebhookService } from '../jobs/webhook/service.js';
import { registerJobsDiagRoutes } from '../dev-diag.js';
import { defaultKeysDir, platformKeyStore } from '../secrets-key/index.js';
import { accountZone, DEFAULT_SETTINGS } from '../settings.js';
import { promptTextFrom } from '../prompt-text.js';
import { moveWebhookAccess } from '../permissions/migrate.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';
import type { NotificationsArea } from './notifications.js';
import type { PermissionsArea } from './permissions.js';

/**
 * The job store, opened early because a chat's completion notice asks it
 * whether the job behind the chat has silenced it. The scheduling half is
 * `buildJobsArea`.
 */
export function openJobStore(
  app: FastifyInstance,
  opts: BuildOptions,
  core: CoreArea,
): JobsInterface & AddressBook {
  if (opts.jobsStore) return opts.jobsStore;
  const store = new JobStore({
    dataDir: core.accountDir,
    addressKeyStore: () =>
      platformKeyStore({
        accountDir: core.accountDir,
        dataDir: core.serverDir,
        keysDir: defaultKeysDir(),
      }),
    logger: core.log.child({ component: 'job-store' }),
    // Tests pass a registry rather than a data dir and must not accumulate fs watchers.
    watch: opts.jobsWatch ?? opts.dataDir !== undefined,
  });
  store.grantAtUpgrade(core.accountDir);
  app.addHook('onClose', async () => store.close());
  return store;
}

export interface JobsArea {
  jobDispatcher: JobDispatcher;
  cronScheduler: CronScheduler;
  recurrenceScheduler: RecurrenceScheduler;
  hooks: HooksInterface;
  hookRunner: HookRunner;
  requestLog: RequestLog;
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
    permissions: PermissionsArea;
  },
): JobsArea {
  const { log, registry, accountDir, secret, idGenerator, notificationLog, chatState, hostLink } =
    core;
  const { jobs, settings, notifications, permissions } = deps;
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
    // A `continue` fire spawns or messages by whether its chat is in the roster; the roster is read in before the fire decides.
    chatsReady: async (chatIds) =>
      new Map(
        await Promise.all(
          chatIds.map(async (id) => {
            await chatState.open(id);
            return [id, await core.store.records.nextSeq(id)] as const;
          }),
        ),
      ),
    chatExists: (chatId) => chatState.held(chatId) !== undefined && !chatState.lostOnHost(chatId),
    // A `message` action's host is the one its target chat lives on.
    chatHost: (chatId) => chatState.held(chatId)?.hostId ?? null,
    chatModel: (chatId) => chatState.held(chatId)?.model ?? null,
    // The concurrency gate holds a slot until its chat stops holding work.
    chatStatus: {
      onStatus: (listener) => chatState.onStatus(listener),
      onHostSynced: (listener) => chatState.onHostSynced(listener),
      status: (chatId) => chatState.held(chatId)?.chatStatus,
      expectSpawn: (chatId, spawn) => chatState.expectSpawn(chatId, spawn),
      jobOf: (chatId) => chatState.held(chatId)?.jobId ?? null,
    },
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
    hostFor: async (job) =>
      job.action.type === 'message'
        ? ((await chatState.open(job.action.chatId))?.hostId ?? null)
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

  const chatHost = async (chatId: string): Promise<string | null> =>
    (await chatState.open(chatId))?.hostId ?? null;
  // Installed hosts and apps still see a chat's subscriptions as jobs.
  const legacyJobs = withSubscriptionJobs(jobs);
  hostLink.setOutsideGrants?.(
    (id) => (jobs.subscriptions.get(id) ?? jobs.get(id))?.outsideAccess !== undefined,
  );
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
    setOutsideAccess: (id, access) => jobs.setOutsideAccess(id, access),
    roster: core.store.roster,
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
  // The request log, and what manages webhooks (spec/08 § Request log).
  const requestLog = new RequestLog(
    accountDir,
    log.child({ component: 'webhook-requests' }),
    undefined,
    opts.webhookRequestRetentionDays ?? 30,
  );
  requestLog.start();
  const webhookService = new WebhookService({
    jobs,
    requests: requestLog,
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
  moveWebhookAccess(
    accountDir,
    permissions.allowances,
    (running) => webhookService.endPending(running),
    log,
  );
  importWebhookOutbox(accountDir, log, (hostId, event) =>
    hostLink.sendTo(hostId, 'webhook-delivery', event),
  );
  const delivery = new SubscriptionDelivery({
    hostLink,
    logger: log.child({ component: 'subscription-delivery' }),
    chatHost,
  });
  registerWebhookRoutes(app, {
    jobs,
    dispatcher: jobDispatcher,
    delivery,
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
    permissions: permissions.permissions,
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
    refuseAway: core.refuseAway,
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
    hostWaker.stop();
    cronScheduler.stop();
    recurrenceScheduler.stop();
    jobDispatcher.close();
    detachJobsBridge();
    detachWebhooksBridge();
    requestLog.stop();
    if (hooks instanceof HookStore) await hooks.close();
  });

  return { jobDispatcher, cronScheduler, recurrenceScheduler, hooks, hookRunner, requestLog };
}
