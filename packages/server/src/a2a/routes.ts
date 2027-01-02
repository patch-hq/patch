// A2A (spec/01 § Reading chats over A2A): a connected app reads how the work in its chats stands through the open
// standard. The app proves itself with its key, as it does on the app API, and sees only its own items' chats.

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { appOfRequest, chatUrl, originOf, shownMessage } from '../app-items/shown.js';
import { AppItemError, type AppItemStore, type StoredApp } from '../app-items/store.js';
import type { AppTasks } from '../app-items/tasks.js';
import type { ReadTask } from '../app-items/tasks-ops.js';
import { agentCard } from './card.js';
import {
  A2A_VERSION,
  A2aError,
  CARD_PATH,
  CHAT_EXTENSION,
  GetTaskParams,
  ListTasksParams,
  pageToken,
  parseParams,
  RPC_PATH,
  rpcError,
  rpcRequest,
  rpcResult,
  taskState,
  type RpcId,
} from './protocol.js';

const CARD_MAX_AGE_S = 300;
const BODY_LIMIT = 64 * 1024;

export interface A2aDeps {
  store: AppItemStore;
  tasks: Pick<AppTasks, 'get' | 'page'>;
  publicUrl: () => string;
  version: string;
  logger: Logger;
}

const OFFLINE = "This chat's computer is offline. What is said here is from before it went.";

/** The agent's last words, after a word on its computer when that is away: the standard has no status for it. */
const statusParts = ({ message, offline }: ReadTask): object[] => [
  ...(offline ? [{ text: OFFLINE, mediaType: 'text/plain' }] : []),
  ...(message !== null ? [{ text: shownMessage(message), mediaType: 'text/markdown' }] : []),
];

/** What the agent gave as its result; a task without one came to rest with none. */
const artifactsOf = ({ result }: ReadTask): object[] => {
  if (result === null) return [];
  const { id, about, happened, context, link } = result;
  const words = [happened, context].filter((w) => w !== undefined);
  return [
    {
      artifactId: id,
      name: about,
      parts: [
        ...words.map((text) => ({ text, mediaType: 'text/markdown' })),
        ...(link !== undefined ? [{ url: link }] : []),
      ],
    },
  ];
};

type Method = (app: StoredApp, params: unknown) => Promise<object>;

export function registerA2aRoutes(app: FastifyInstance, deps: A2aDeps): void {
  const { store, tasks, publicUrl } = deps;

  const shown = (task: ReadTask, { artifacts }: { artifacts: boolean }) => {
    const item = store.item(task.appId, task.itemId);
    const contextId = task.chatId;
    const url = chatUrl(publicUrl(), task.chatId);
    const parts = statusParts(task);
    return {
      id: task.taskId,
      contextId,
      status: {
        state: taskState(task.state),
        timestamp: new Date(task.statusAt).toISOString(),
        ...(parts.length > 0
          ? {
              message: {
                messageId: [task.chatId, task.said, ...(task.offline ? ['offline'] : [])].join('-'),
                contextId,
                taskId: task.taskId,
                role: 'ROLE_AGENT',
                parts,
              },
            }
          : {}),
      },
      ...(artifacts ? { artifacts: artifactsOf(task) } : {}),
      metadata: {
        [CHAT_EXTENSION]: {
          itemId: task.itemId,
          title: item.title,
          ...(url !== null ? { url } : {}),
          offline: task.offline,
          ...(task.ended !== null ? { ended: task.ended } : {}),
          ...(task.reason !== null ? { reason: task.reason } : {}),
        },
      },
    };
  };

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

  const noNotices: Method = async () => {
    throw new A2aError('PUSH_NOTIFICATION_NOT_SUPPORTED', 'This agent sends no notifications');
  };

  const methods = new Map<string, Method>([
    ['ListTasks', listTasks],
    ['GetTask', getTask],
    ['CreateTaskPushNotificationConfig', noNotices],
    ['GetTaskPushNotificationConfig', noNotices],
    ['ListTaskPushNotificationConfigs', noNotices],
    ['DeleteTaskPushNotificationConfig', noNotices],
  ]);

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
    const origin = originOf(publicUrl());
    if (origin === '') {
      return reply
        .code(503)
        .send({ error: 'This server has no public address (PATCH_PUBLIC_URL)' });
    }
    const card = JSON.stringify(agentCard(origin, deps.version));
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
          const method = methods.get(call.method);
          if (!method) {
            throw new A2aError('UNSUPPORTED_OPERATION', `${call.method} is not supported`);
          }
          const result = await method(from, call.params);
          return reply.header('a2a-extensions', CHAT_EXTENSION).send(rpcResult(id, result));
        } catch (err) {
          const { status, error } = refused(err);
          if (status === 401) reply.header('www-authenticate', 'Bearer');
          return reply.code(status).send(rpcError(id, error));
        }
      },
    );
  });
}
