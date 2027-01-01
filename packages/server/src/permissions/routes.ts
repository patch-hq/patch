// What a host asks and says about agent access, and the levels a person gave chats (spec/10 § Agent access).

import type { FastifyInstance } from 'fastify';
import { needsPerson, type WireEvent } from '@patch/wire';
import { CancelBody, CheckBody, SettingGroup, type ChatLevels } from '@patch/wire/access';
import { isAgents, isPerson } from '../caller/caller.js';
import { authed, hostAuthed } from '../http/authed.js';
import type { Registry } from '../registry.js';
import type { Approvals } from './approvals.js';
import type { Levels } from './levels.js';
import { invalidUse, type Permissions } from './permit.js';

export interface PermissionRoutesDeps {
  registry: Registry;
  permissions: Permissions;
  levels: Levels;
  approvals: Approvals;
  /** The host that holds a chat, and a way to send it a frame. */
  hostOf: (chatId: string) => Promise<string | undefined>;
  sendToHost: (hostId: string, event: WireEvent) => boolean;
}

export function registerPermissionRoutes(app: FastifyInstance, deps: PermissionRoutesDeps): void {
  const { registry, permissions, levels, approvals, hostOf, sendToHost } = deps;

  app.post(
    '/api/permissions/check',
    hostAuthed(registry, async (req, reply, hostId) => {
      // A host from before agent access reads only the old refusal, and is told so before its body is read.
      if (permissions.isTooOld({ hostId })) {
        return reply.code(403).send(permissions.refusal('host_too_old'));
      }
      const parsed = CheckBody.safeParse(req.body);
      const problem = parsed.success ? invalidUse(parsed.data.uses) : parsed.error.message;
      if (!parsed.success || problem !== undefined) {
        return reply.code(400).send({ error: 'invalid_input', message: problem });
      }
      const { chatId, uses, digest, approvalId, restricted } = parsed.data;
      const permission = await permissions.permit({
        asker: { hostId, chatId, approvalId, restricted },
        uses,
        runs: { digest },
      });
      return permission.ok ? { ok: true } : reply.code(403).send(permission.refusal);
    }),
  );

  app.post(
    '/api/permissions/cancel',
    hostAuthed(registry, async (req, reply, hostId) => {
      const parsed = CancelBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_input', message: parsed.error.message });
      }
      return { ok: true, cancelled: approvals.cancel(parsed.data.approvalId, hostId) };
    }),
  );

  /** What chats were let do without asking, for an app from before levels: nothing is listed to it. */
  app.get(
    '/api/permissions/allowances',
    authed(registry, async () => ({ allowances: [] })),
  );

  /** A level never counts in a turn outside content started: those ask about everything, so only the groups are listed. */
  app.get<{ Params: { chatId: string } }>(
    '/api/permissions/chats/:chatId',
    authed<{ Params: { chatId: string } }>(
      registry,
      async (req): Promise<ChatLevels> => ({
        groups: [...levels.groupsOf(req.params.chatId)],
      }),
    ),
  );

  type One = { Params: { chatId: string; group: string } };
  app.delete<One>(
    '/api/permissions/chats/:chatId/:group',
    authed<One>(registry, async (req, reply, caller) => {
      if (!isPerson(caller) && !isAgents(caller)) {
        return reply.code(403).send(needsPerson('change what a chat is allowed'));
      }
      const group = SettingGroup.safeParse(req.params.group);
      if (!group.success || !levels.take(req.params.chatId, group.data)) {
        return reply.code(404).send({ error: 'not_found', message: 'that chat is not allowed it' });
      }
      return { ok: true };
    }),
  );

  /**
   * A level the host holds (files, screen) is undone by the host, which knows what the request granted.
   * Only a person's app may ask; the host ignores a request that granted nothing.
   */
  type Granted = { Params: { chatId: string; requestId: string } };
  app.delete<Granted>(
    '/api/permissions/chats/:chatId/requests/:requestId',
    authed<Granted>(registry, async (req, reply, caller) => {
      if (!isPerson(caller)) {
        return reply.code(403).send(needsPerson('change what a chat is allowed'));
      }
      const { chatId, requestId } = req.params;
      const hostId = await hostOf(chatId);
      if (hostId === undefined)
        return reply.code(404).send({ error: 'not_found', message: 'no such chat' });
      if (!sendToHost(hostId, { type: 'chat.level_undo', chatId, requestId })) {
        return reply
          .code(503)
          .send({ error: 'host_offline', message: "the chat's computer is offline" });
      }
      return { ok: true };
    }),
  );
}
