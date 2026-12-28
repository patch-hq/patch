// What a host asks and says about sensitive actions, and the list of chats always allowed (spec/10 § Callers).

import type { FastifyInstance } from 'fastify';
import {
  Area,
  needsPerson,
  PermissionCancelBody,
  PermissionCheckBody,
  type PermissionAllowances,
} from '@patch/wire';
import { isPersonsApp } from '../caller/caller.js';
import type { ChatState } from '../chat-state.js';
import { authed, hostAuthed } from '../http/authed.js';
import type { Registry } from '../registry.js';
import type { Allowances } from './allowances.js';
import type { Approvals } from './approvals.js';
import { invalidUse, type Permissions } from './permit.js';

export interface PermissionRoutesDeps {
  registry: Registry;
  chats: Pick<ChatState, 'open'>;
  permissions: Permissions;
  allowances: Allowances;
  approvals: Approvals;
}

export function registerPermissionRoutes(app: FastifyInstance, deps: PermissionRoutesDeps): void {
  const { registry, chats, permissions, allowances, approvals } = deps;

  app.post(
    '/api/permissions/check',
    hostAuthed(registry, async (req, reply, hostId) => {
      const parsed = PermissionCheckBody.safeParse(req.body);
      const problem = parsed.success ? invalidUse(parsed.data.uses) : parsed.error.message;
      if (!parsed.success || problem !== undefined) {
        return reply.code(400).send({ error: 'invalid_input', message: problem });
      }
      const { chatId, uses, digest, approvalId, restricted } = parsed.data;
      const permission = await permissions.permit({
        asker: { hostId, chatId, approvalId, restricted },
        uses,
        runs: { digest },
        lineage: 'unless-restricted',
      });
      return permission.ok ? { ok: true } : reply.code(403).send(permission.refusal);
    }),
  );

  app.post(
    '/api/permissions/cancel',
    hostAuthed(registry, async (req, reply, hostId) => {
      const parsed = PermissionCancelBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid_input', message: parsed.error.message });
      }
      return { ok: true, cancelled: approvals.cancel(parsed.data.approvalId, hostId) };
    }),
  );

  app.get(
    '/api/permissions/allowances',
    authed(registry, async (): Promise<PermissionAllowances> => {
      const listed = allowances.list().map(async ({ chatId, areas }) => {
        const row = await chats.open(chatId);
        return { chatId, ...(row?.name ? { name: row.name } : {}), areas };
      });
      return { allowances: await Promise.all(listed) };
    }),
  );

  type One = { Params: { chatId: string; area: string } };
  app.delete<One>(
    '/api/permissions/allowances/:chatId/:area',
    authed<One>(registry, async (req, reply, caller) => {
      if (!isPersonsApp(caller)) {
        return reply.code(403).send(needsPerson('change what a chat is always allowed'));
      }
      const area = Area.safeParse(req.params.area);
      if (!area.success || !allowances.remove(req.params.chatId, area.data)) {
        return reply.code(404).send({ error: 'not_found', message: 'that chat is not allowed it' });
      }
      return { ok: true };
    }),
  );
}
