import type { FastifyInstance } from 'fastify';
import type { ChatSummary, NotifyEvent, PhoneControlEvent } from '@patch/wire';
import type { AppItemStore } from '../app-items/store.js';
import { BatchStore } from '../batch/store.js';
import { registerBatchRoutes } from '../batch/routes.js';
import { registerDevDiagRoutes } from '../dev-diag.js';
import type { JobsInterface } from '../jobs/types.js';
import { BatchNotifier } from '../notifications/batch.js';
import { CallOrchestrator } from '../notifications/call-orchestrator.js';
import { ChatCompletionNotifier } from '../notifications/chat-complete.js';
import { registerNotificationLogRoutes } from '../notifications/log-routes.js';
import { NeedsYouNotifier } from '../notifications/needs-you.js';
import { NotificationRouter } from '../notifications/router.js';
import { registerDeviceLogRoutes, type DeviceLogPuller } from '../device-log-routes.js';
import { registerNotificationRoutes } from '../notifications/routes.js';
import { deliverVoiceResult } from '../notifications/voice-result.js';
import { pendingRequests } from '../pending-requests.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';
import { ordinaryChats } from '../subagent-frames.js';
import type { DevicesArea } from './devices.js';

export interface NotificationsArea {
  router: NotificationRouter;
  callOrchestrator: CallOrchestrator;
  chatCompletionNotifier: ChatCompletionNotifier;
  needsYou: NeedsYouNotifier;
  batchStore: BatchStore;
  batchNotifier: BatchNotifier;
  /** Raises something the server itself has to say, on the bell and to the devices that should hear it. */
  notify(event: NotifyEvent): void;
  /** Pulls a connected phone's or desktop's developer log (spec/21). */
  deviceLogs: DeviceLogPuller;
}

/**
 * How the user is told something: what an agent or host raises is logged on the
 * bell and routed to the surfaces and phones that should hear it, calls ring,
 * and a chat that finishes, waits on them or belongs to a batch says so once.
 */
export function buildNotificationsArea(
  app: FastifyInstance,
  core: CoreArea,
  settings: SharedSettingsService,
  devices: DevicesArea,
  jobs: JobsInterface,
  appItems: Pick<AppItemStore, 'isQuiet'>,
): NotificationsArea {
  const {
    log,
    registry,
    accountDir,
    now,
    secret,
    idGenerator,
    presence,
    connections,
    push,
    notificationLog,
    chatState,
    hostLink,
  } = core;

  const isSilent = (row: ChatSummary): boolean =>
    core.store.roster.isSnoozed(row) || appItems.isQuiet(row.chatId);
  const isChatSilent = async (chatId: string): Promise<boolean> => {
    const row = await chatState.open(chatId);
    return row !== undefined && isSilent(row);
  };
  const router = new NotificationRouter({
    announce: (a) => devices.control.announce(a),
    logger: log.child({ component: 'notification-router' }),
    registry,
    presence,
    deviceLevel: (surfaceId) => settings.current().deviceNotifications[surfaceId],
    connections,
    dataDir: accountDir,
    pushBackend: push,
    isChatSilent,
    nowMs: now,
  });

  const batchStore = new BatchStore({
    dataDir: accountDir,
    enabled: () => settings.current().experimentalBatch,
    logger: log.child({ component: 'batch-store' }),
    nowMs: now,
  });
  const batchNotifier = new BatchNotifier({
    store: batchStore,
    chats: chatState,
    router,
    logger: log.child({ component: 'batch-notifier' }),
    now,
  });
  hostLink.onEvent(ordinaryChats(chatState, (event) => void batchNotifier.observe(event)));
  settings.onChanged(() => void batchNotifier.recomputeTriggers());
  void batchNotifier.start();
  registerBatchRoutes(app, { registry, store: batchStore, notifier: batchNotifier });

  const callOrchestrator = new CallOrchestrator({
    logger: log.child({ component: 'call-orchestrator' }),
    connections,
    hostLink,
    chats: chatState,
    router,
    isChatSilent,
    idGenerator,
    reach: () => settings.current().reach,
    agentCalls: () => {
      const { agentsCanCall, agentCallAutoAnswer } = settings.current();
      return { canCall: agentsCanCall, autoAnswer: agentCallAutoAnswer };
    },
    speakTarget: () => {
      const account = registry.getAccount();
      return account ? presence.speakTarget(account.accountId, now()) : null;
    },
    userAtComputer: () => {
      const account = registry.getAccount();
      return account ? presence.isComputerActive(account.accountId, now()) : false;
    },
  });

  // Subscribed after the chat state, so the chat it reads has already
  // applied the very `chat.state` being handled.
  const chatCompletionNotifier = new ChatCompletionNotifier({
    chats: chatState,
    router,
    logger: log.child({ component: 'chat-complete' }),
    // A job's `notifyOnComplete: false` silences the chats that job creates.
    jobs: {
      jobIdForChat: (chatId) => chatState.held(chatId)?.jobId ?? null,
      job: (jobId) => jobs.get(jobId) ?? null,
    },
    // A running batch's member is silent; the batch's own check-in stands in.
    batch: { isSuppressedMember: (chatId) => batchStore.isSuppressedMember(chatId) },
  });
  hostLink.onEvent(ordinaryChats(chatState, (event) => chatCompletionNotifier.observe(event)));

  // A chat that needs the user is pushed to, and reminded, until it is dealt with.
  const needsYou = new NeedsYouNotifier({
    db: core.store.db,
    chats: chatState,
    router,
    openRequests: (chatId, row) => pendingRequests(core.store.records, chatId, row),
    bell: (event) =>
      notificationLog.add({
        chatId: event.chatId,
        message: event.message,
        importance: 'normal',
        ...(event.cardId ? { cardId: event.cardId } : {}),
      }),
    isSilent,
    reminderMinutes: () => settings.current().needsYouReminderMinutes,
    logger: log.child({ component: 'needs-you' }),
    now,
  });
  needsYou.start();
  app.addHook('onClose', async () => needsYou.close());
  hostLink.onEvent((event) => needsYou.observe(event));
  settings.onChanged(() => needsYou.reminderChanged());

  // What an agent or host raised: logged on the bell, then routed.
  const routeNotify = async (event: NotifyEvent): Promise<void> => {
    // A snoozed chat, or one an app keeps quiet, is silent everywhere, the bell included, and nothing dropped is replayed.
    if (await isChatSilent(event.chatId)) {
      log.info({ chatId: event.chatId, kind: event.kind }, 'notify dropped: chat is silent');
      return;
    }
    // A call ring is not a message.
    if (event.kind !== 'call') {
      notificationLog.add({
        chatId: event.chatId,
        message: event.message,
        importance: event.priority ?? 'normal',
        ...(event.deepLink ? { deepLink: event.deepLink } : {}),
      });
    }
    void router.route(event).catch((err: unknown) => {
      log.warn({ err: (err as Error).message }, 'notify route failed');
    });
  };
  const notifyUser = (event: NotifyEvent): void =>
    void routeNotify(event).catch((err: unknown) => {
      log.warn({ err: (err as Error).message }, 'notify failed');
    });
  // A host is not trusted to have checked either rule itself. Each is said once per host, so
  // one that keeps asking cannot flood the log.
  const refusedPhoneControl = new Set<string>();
  const relayPhoneControl = (event: PhoneControlEvent, fromHostId: string | null): void => {
    const { chatId, command } = event;
    const refusal = !settings.current().experimentalPhoneControl
      ? 'Phone control is off'
      : command.kind !== 'media'
        ? 'only media keys can be sent'
        : chatState.held(chatId)?.hostId !== fromHostId
          ? 'the chat is not on that computer'
          : null;
    if (refusal !== null) {
      const once = `${fromHostId}\0${refusal}`;
      if (refusedPhoneControl.has(once)) return;
      refusedPhoneControl.add(once);
      log.warn(
        { hostId: fromHostId, chatId, kind: command.kind, refusal },
        'phone.control: refused',
      );
      const host = fromHostId === null ? 'an unknown computer' : registry.hostLabel(fromHostId);
      notificationLog.add({
        message: `Blocked a phone command (${command.kind}) from ${host}: ${refusal}.`,
        importance: 'normal',
      });
      return;
    }
    // No confirmation comes back, so a phone that is not connected is said in the bell.
    if (connections.sendToKind('mobile', event) === 0) {
      log.warn({ chatId, kind: command.kind }, 'phone.control: no phone connected');
      notificationLog.add({
        chatId,
        message: `Could not reach your phone (${command.kind}): the app is not connected.`,
        importance: 'normal',
      });
    }
  };
  hostLink.onEvent((event, fromHostId) => {
    if (event.type === 'notify') {
      // What a chat asks of the user is pushed from its status, not from the host's call.
      if (event.kind === 'ask') return;
      notifyUser(event);
      return;
    }
    // An answer a call was owed lands once it has ended, by the same rules as any other interrupt.
    if (event.type === 'voice.result') {
      deliverVoiceResult(event, {
        notify: notifyUser,
        speak: (speak) =>
          void callOrchestrator.startCall(speak).catch((err: unknown) => {
            log.warn({ err: (err as Error).message }, 'voice result: speaking it failed');
          }),
        reach: () => settings.current().reach,
      });
      return;
    }
    if (event.type === 'phone.control') {
      relayPhoneControl(event, fromHostId);
      return;
    }
    if (event.type === 'patch.call') {
      void callOrchestrator.startCall(event).catch((err: unknown) => {
        log.warn({ err: (err as Error).message }, 'patch.call start failed');
      });
    }
  });

  registerNotificationLogRoutes(app, { registry, log: notificationLog, needsYou });
  const deviceLogs = registerDeviceLogRoutes(app, {
    logger: log.child({ component: 'device-log' }),
    registry,
    presence,
    connections,
    settings,
    idGenerator,
  });
  registerNotificationRoutes(app, {
    logger: log.child({ component: 'notification-routes' }),
    registry,
    hostLink,
    presence,
    connections,
    nowMs: now,
    idGenerator,
  });

  // Hard-gated off in production; each route also needs the internal token.
  const devDiag = process.env.NODE_ENV !== 'production' && process.env['PATCH_DEV_DIAG'] === '1';
  if (devDiag) log.warn({}, 'PATCH_DEV_DIAG=1 — dev diagnostic routes enabled (DEV/TEST ONLY)');
  if (devDiag && secret !== undefined) {
    registerDevDiagRoutes(app, {
      logger: log.child({ component: 'dev-diag' }),
      hostLink,
      internalToken: secret,
      idGenerator,
      callOrchestrator,
    });
  }

  return {
    router,
    callOrchestrator,
    chatCompletionNotifier,
    needsYou,
    batchStore,
    batchNotifier,
    notify: notifyUser,
    deviceLogs,
  };
}
