import type { FastifyInstance } from 'fastify';
import { isMemoryFileName, type MemoryChange, type MemoryChangesEvent } from '@patch/wire';
import { authed, called } from '../http/authed.js';
import { mayReachAccount } from '../chat-routes/shared.js';
import type { ReachGate } from '../reach-gate.js';
import { MemoryStore } from '../memories.js';
import type { CoreArea } from './core.js';

/** The surface id memory frames to hosts are sent under. */
const MEMORIES_SURFACE = 'memories';

/** What one frame to a host may carry before it is split, so a thousand memories never make one message. */
const BATCH_CHARS = 256_000;

function batches(entries: MemoryChange[]): MemoryChange[][] {
  const out: MemoryChange[][] = [];
  let current: MemoryChange[] = [];
  let size = 0;
  for (const e of entries) {
    if (current.length > 0 && size + e.text.length > BATCH_CHARS) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(e);
    size += e.text.length;
  }
  out.push(current);
  return out;
}

/**
 * The account's memories: kept once, sent to every host that asks for what it
 * lacks and to all of them when one changes, read and edited by surfaces over
 * REST. A surface is only told that something changed, never given the list.
 */
export function buildMemoriesArea(
  app: FastifyInstance,
  core: CoreArea,
  gate: Pick<ReachGate, 'switchOn'>,
): MemoryStore {
  const { registry, accountDir, hostLink, connections, now } = core;
  const store = new MemoryStore(`${accountDir}/memories.jsonl`, now);

  const changed = (entries: MemoryChange[]): void => {
    if (entries.length === 0) return;
    const event: MemoryChangesEvent = {
      type: 'memory.changes',
      seq: store.seq,
      entries,
      done: true,
    };
    for (const hostId of hostLink.onlineHostIds()) {
      hostLink.sendTo(hostId, MEMORIES_SURFACE, event);
    }
    connections.sendToAll({ type: 'memories.changed' });
  };

  hostLink.onEvent((event) => {
    if (event.type === 'host.memory_sync') {
      const entries = store.changesSince(event.since > store.seq ? 0 : event.since, event.scope);
      const parts = batches(entries);
      parts.forEach((part, i) => {
        hostLink.sendTo(event.hostId, MEMORIES_SURFACE, {
          type: 'memory.changes',
          seq: store.seq,
          entries: part,
          done: i === parts.length - 1,
          ...(event.scope !== undefined ? { scope: event.scope } : {}),
        });
      });
    } else if (event.type === 'host.memory_up') {
      const origin = { hostId: event.hostId, project: event.project };
      // Every host joins the name to its memory folder, so one that could leave it goes no further.
      const put = event.put.filter((item) => isMemoryFileName(item.file));
      if (put.length < event.put.length) {
        const refused = event.put.filter((item) => !isMemoryFileName(item.file));
        app.log.error(
          { hostId: event.hostId, files: refused.map((item) => item.file) },
          'memories: refused files whose names are not memory file names',
        );
      }
      changed([
        ...event.del.flatMap((id) => store.delete(id) ?? []),
        ...put.flatMap((item) => store.put(origin, item)),
      ]);
    }
  });

  type ListQuery = {
    Querystring: { scope?: string; type?: string; q?: string; offset?: string; limit?: string };
  };
  type ById = { Params: { id: string } };
  app.get<ListQuery>(
    '/api/memories',
    called<ListQuery>(async (req, reply, caller) => {
      if (!mayReachAccount(gate, req, reply, caller)) return reply;
      const { scope, type, q, offset, limit } = req.query;
      return store.list({
        ...(scope ? { scope } : {}),
        ...(type ? { type } : {}),
        ...(q ? { q } : {}),
        offset: Math.max(0, Number(offset) || 0),
        limit: Math.min(200, Math.max(1, Number(limit) || 50)),
      });
    }),
  );
  app.get<ById>(
    '/api/memories/:id',
    called<ById>(async (req, reply, caller) => {
      if (!mayReachAccount(gate, req, reply, caller)) return reply;
      const memory = store.get(req.params.id);
      return memory ?? reply.code(404).send({ error: 'not_found', message: 'no such memory' });
    }),
  );
  type Edit = ById & { Body: { body?: unknown } };
  app.put<Edit>(
    '/api/memories/:id',
    authed<Edit>(registry, async (req, reply) => {
      const body = req.body?.body;
      if (typeof body !== 'string') {
        return reply.code(400).send({ error: 'invalid_input', message: 'body must be text' });
      }
      const change = store.edit(req.params.id, body);
      if (!change) return reply.code(404).send({ error: 'not_found', message: 'no such memory' });
      changed([change]);
      return { ok: true };
    }),
  );
  app.delete<ById>(
    '/api/memories/:id',
    authed<ById>(registry, async (req, reply) => {
      const change = store.delete(req.params.id);
      if (!change) return reply.code(404).send({ error: 'not_found', message: 'no such memory' });
      changed([change]);
      return { ok: true };
    }),
  );
  return store;
}
