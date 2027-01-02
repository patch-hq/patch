// A2A (spec/01 § Reading chats over A2A): a connected app reads how the work in its chats stands through the open
// standard. The app proves itself with its key, as it does on the app API, and sees only its own items' chats.

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { appOfRequest, chatUrl, originOf } from '../app-items/shown.js';
import { AppItemError, type AppItemStore, type StoredApp } from '../app-items/store.js';
import type { AppTasks } from '../app-items/tasks.js';
import type { ReadTask } from '../app-items/tasks-ops.js';
import { agentCard } from './card.js';
import { eventStream } from './stream.js';
import { PushNotices, type PushNoticesDeps } from './push.js';
import { eventsOf, taskShown } from './tasks.js';
import {
  A2A_VERSION,
  A2aError,
  CARD_PATH,
  CHAT_EXTENSION,
  CreatePushConfigParams,
  GetTaskParams,
  ListPushConfigsParams,
  ListTasksParams,
  pageToken,
  parseParams,
  PushConfigParams,
  RPC_PATH,
  rpcError,
  rpcRequest,
  rpcResult,
  SubscribeToTaskParams,
  type RpcId,
} from './protocol.js';

const CARD_MAX_AGE_S = 300;
const BODY_LIMIT = 64 * 1024;
/** The standard's own methods that are not answered here. */
const NOT_YET = new Set(['SendMessage', 'SendStreamingMessage', 'CancelTask']);
const NO_ADDRESS = 'This server has no public address (PATCH_PUBLIC_URL)';

export interface A2aDeps {
  store: AppItemStore;
  tasks: Pick<AppTasks, 'get' | 'page' | 'watch' | 'onRecorded'>;
  push: Pick<PushNoticesDeps, 'db' | 'key' | 'idGenerator' | 'fetch'>;
  publicUrl: () => string;
  version: string;
  logger: Logger;
}

type Method = (app: StoredApp, params: unknown) => Promise<object>;
/** Gives its results to `tell` until it calls `end` or is stopped. Rejects while it has given none. */
type StreamMethod = (
  app: StoredApp,
  params: unknown,
  tell: (result: object) => void,
  end: () => void,
) => Promise<() => void>;

export function registerA2aRoutes(app: FastifyInstance, deps: A2aDeps): void {
  const { store, tasks, publicUrl } = deps;

  const shown = (task: ReadTask, show: { artifacts: boolean }) =>
    taskShown(
      task,
      {
        title: store.item(task.appId, task.itemId).title,
        url: chatUrl(publicUrl(), task.chatId),
      },
      show,
    );

  const push = new PushNotices({
    ...deps.push,
    store,
    tasks,
    logger: deps.logger,
    shown: (task) => shown(task, { artifacts: true }),
  });
  tasks.onRecorded((appId, taskId) => {
    push.changed(appId, taskId).catch((err: unknown) => deps.logger.error({ err }, 'a2a push'));
  });
  app.addHook('onReady', () => push.start());
  app.addHook('onClose', async () => push.stop());

  const listTasks: Method = async (from, params) => {
    const ask = parseParams(ListTasksParams, params);
    const page = await tasks.page({
      appId: from.id,
      chatId: ask.contextId,
      state: ask.status,
      since: ask.statusTimestampAfter ?? 0,
      after: ask.pageToken ?? null,
      limit: ask.pageSize,
    });
    return {
      tasks: page.tasks.map((t) => shown(t, { artifacts: ask.includeArtifacts })),
      nextPageToken: page.more ? pageToken(page.tasks.at(-1)!) : '',
      pageSize: ask.pageSize,
      totalSize: page.total,
    };
  };

  const getTask: Method = async (from, params) => {
    const { id } = parseParams(GetTaskParams, params);
    const task = await tasks.get(from.id, id);
    if (!task) throw new A2aError('TASK_NOT_FOUND', 'No such task');
    return shown(task, { artifacts: true });
  };

  const subscribeToTask: StreamMethod = async (from, params, tell, end) => {
    const { id } = parseParams(SubscribeToTaskParams, params);
    const watch = await tasks.watch(from.id, id, (task) => {
      if (task !== null) eventsOf(task).forEach(tell);
      if (task === null || task.ended !== null) end();
    });
    if (!watch) throw new A2aError('TASK_NOT_FOUND', 'No such task');
    if (watch.task.ended !== null) {
      watch.stop();
      throw new A2aError('UNSUPPORTED_OPERATION', 'The task has ended');
    }
    tell({ task: shown(watch.task, { artifacts: true }) });
    return watch.stop;
  };

  const createPushConfig: Method = (from, params) =>
    push.create(from.id, parseParams(CreatePushConfigParams, params));

  const getPushConfig: Method = (from, params) => {
    const { taskId, id } = parseParams(PushConfigParams, params);
    return push.get(from.id, taskId, id);
  };

  const listPushConfigs: Method = async (from, params) => {
    const { taskId } = parseParams(ListPushConfigsParams, params);
    return { configs: await push.list(from.id, taskId), nextPageToken: '' };
  };

  const deletePushConfig: Method = async (from, params) => {
    const { taskId, id } = parseParams(PushConfigParams, params);
    await push.drop(from.id, taskId, id);
    return {};
  };

  const cardHere = () => {
    const origin = originOf(publicUrl());
    return origin === '' ? null : agentCard(origin, deps.version);
  };

  const getExtendedCard: Method = async () => {
    const card = cardHere();
    if (!card) throw new A2aError('EXTENDED_AGENT_CARD_NOT_CONFIGURED', NO_ADDRESS);
    return card;
  };

  const methods = new Map<string, Method>([
    ['ListTasks', listTasks],
    ['GetTask', getTask],
    ['CreateTaskPushNotificationConfig', createPushConfig],
    ['GetTaskPushNotificationConfig', getPushConfig],
    ['ListTaskPushNotificationConfigs', listPushConfigs],
    ['DeleteTaskPushNotificationConfig', deletePushConfig],
    ['GetExtendedAgentCard', getExtendedCard],
  ]);

  const streams = new Map<string, StreamMethod>([['SubscribeToTask', subscribeToTask]]);

  const callerOf = (req: FastifyRequest): StoredApp => {
    const from = appOfRequest(store, req);
    if (!from) throw new A2aError('UNAUTHENTICATED', 'Not the key of a connected app');
    if (from.usesA2a !== true) {
      throw new A2aError('PERMISSION_DENIED', `${from.name} may not read its chats over A2A`);
    }
    return from;
  };

  /** A request that names no version is from before 1.0. */
  const checkVersion = (req: FastifyRequest): void => {
    const asked =
      req.headers['a2a-version'] ?? (req.query as Record<string, unknown>)['A2A-Version'];
    if (asked === A2A_VERSION) return;
    throw new A2aError('VERSION_NOT_SUPPORTED', `This agent speaks A2A ${A2A_VERSION}`);
  };

  const refused = (err: unknown): { status: number; error: A2aError } => {
    if (err instanceof A2aError) {
      const status = { UNAUTHENTICATED: 401, PERMISSION_DENIED: 403 }[err.reason as string] ?? 200;
      return { status, error: err };
    }
    if (err instanceof AppItemError) {
      return { status: err.status, error: new A2aError('INTERNAL_ERROR', err.message) };
    }
    deps.logger.error({ err }, 'a2a');
    return { status: 500, error: new A2aError('INTERNAL_ERROR', 'Internal error') };
  };

  app.get(CARD_PATH, async (req, reply) => {
    const here = cardHere();
    if (!here) return reply.code(503).send({ error: NO_ADDRESS });
    const card = JSON.stringify(here);
    const etag = `"${createHash('sha256').update(card).digest('base64url')}"`;
    reply.header('cache-control', `public, max-age=${CARD_MAX_AGE_S}`).header('etag', etag);
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.type('application/json').send(card);
  });

  void app.register(async (scope) => {
    // The body is read here, so that one that is not JSON is answered as JSON-RPC says.
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) =>
      done(null, body),
    );
    scope.post<{ Body: string }>(
      RPC_PATH,
      { bodyLimit: BODY_LIMIT },
      async (req, reply: FastifyReply) => {
        let id: RpcId = null;
        try {
          const from = callerOf(req);
          const call = rpcRequest(req.body ?? '');
          id = call.id;
          checkVersion(req);
          reply.header('a2a-extensions', CHAT_EXTENSION);
          const stream = streams.get(call.method);
          if (stream) {
            return await eventStream(reply, (tell, end) =>
              stream(from, call.params, (result) => tell(rpcResult(id, result)), end),
            );
          }
          const method = methods.get(call.method);
          if (!method) {
            const reason = NOT_YET.has(call.method) ? 'UNSUPPORTED_OPERATION' : 'METHOD_NOT_FOUND';
            throw new A2aError(reason, `${call.method} is not supported`);
          }
          const result = await method(from, call.params);
          return reply.send(rpcResult(id, result));
        } catch (err) {
          const { status, error } = refused(err);
          if (status === 401) reply.header('www-authenticate', 'Bearer');
          return reply.code(status).send(rpcError(id, error));
        }
      },
    );
  });
}
