// A chat's artifacts (and Pads), read from its record by type: a surface's own transcript is paged, so a long
// chat's Artifacts row cannot be built from it. Archiving (hiding) is kept beside the artifact files.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type ChatArtifactEvent } from '@patch/wire';
import { isArchived, readArchived, setArchived } from '../artifact-archive.js';
import { MAX_DATA_BYTES } from '../artifact-live.js';
import { artifactPublished, readArtifactStorage } from '../artifacts.js';
import { authed, called } from '../http/authed.js';
import type { RecordStore } from '../record-store.js';
import { chatToChange, knownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const PAGE = 200;

/** The newest `chat.artifact` per artifactId, read back a page at a time. */
export async function latestArtifacts(
  records: RecordStore,
  chatId: string,
): Promise<Map<string, ChatArtifactEvent>> {
  const latest = new Map<string, ChatArtifactEvent>();
  let before: number | undefined;
  for (;;) {
    const page = (await records.latest(chatId, {
      types: ['chat.artifact'],
      limit: PAGE,
      ...(before !== undefined ? { before } : {}),
    })) as ChatArtifactEvent[];
    for (const e of page.reverse()) if (!latest.has(e.artifactId)) latest.set(e.artifactId, e);
    if (page.length < PAGE) return latest;
    before = page.at(-1)!.seq;
  }
}

const artifactRow = (e: ChatArtifactEvent) => ({
  artifactId: e.artifactId,
  title: e.title,
  url: e.url,
  ref: e.ref,
  path: e.path,
  seq: e.seq,
  updatedAt: e.updatedAt,
});

/** The most of a page's saved state an agent is given in the list. */
const SAVED_MAX_CHARS = 16_000;

/** The row with what the user has ticked, picked or typed on the page, for an agent to read. */
function withSaved(deps: ChatRoutesDeps, e: ChatArtifactEvent) {
  const saved = readArtifactStorage(deps.artifactsDir, e.chatId, e.artifactId);
  const chars = JSON.stringify(saved).length;
  if (Object.keys(saved).length === 0) return artifactRow(e);
  return {
    ...artifactRow(e),
    saved: chars > SAVED_MAX_CHARS ? `${chars} characters, too many to list` : saved,
  };
}

const ArchiveBody = z
  .object({
    artifactIds: z.array(z.string().min(1)).min(1).max(1000),
    archived: z.boolean().default(true),
  })
  .strict();

const DataBody = z
  .object({ data: z.union([z.record(z.unknown()), z.array(z.unknown())]) })
  .strict()
  // The host could not read the file: the chat is told, and the page keeps what it shows.
  .or(z.object({ broken: z.string().min(1).max(1000) }).strict());

export function registerArtifactRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  app.get(
    '/api/chats/:id/artifacts',
    called<{ Params: { id: string }; Querystring: { archived?: string; saved?: string } }>(
      async (req, reply, caller) => {
        const withState = req.query.saved === 'true';
        // What the user put on a page is for whoever may change the chat.
        const row = withState
          ? await chatToChange(deps, req, reply, caller, req.params.id)
          : await knownChat(deps, reply, req.params.id);
        if (!row) return reply;
        const wantArchived = req.query.archived === 'true';
        const archivedState = readArchived(deps.artifactsDir, req.params.id);
        const artifacts = [...(await latestArtifacts(deps.records, req.params.id)).values()]
          .filter((e) => isArchived(archivedState, e.artifactId, e.updatedAt) === wantArchived)
          .sort((a, b) => b.seq - a.seq)
          .map((e) => (withState ? withSaved(deps, e) : artifactRow(e)));
        return reply.code(200).send({ artifacts });
      },
    ),
  );

  // One artifact, archived or not: an open artifact tab holds only the ids and asks for the URL here.
  app.get(
    '/api/chats/:id/artifacts/:artifactId',
    authed<{ Params: { id: string; artifactId: string } }>(deps.registry, async (req, reply) => {
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      const found = (await latestArtifacts(deps.records, req.params.id)).get(req.params.artifactId);
      if (!found) {
        return reply
          .code(404)
          .send({ error: 'artifact_not_found', artifactId: req.params.artifactId });
      }
      return reply.code(200).send(artifactRow(found));
    }),
  );

  // The JSON file a page was published with, sent again by the host at each change.
  app.put(
    '/api/chats/:id/artifacts/:artifactId/data',
    { bodyLimit: MAX_DATA_BYTES + 1024 },
    called<{ Params: { id: string; artifactId: string } }>(async (req, reply, caller) => {
      const { id, artifactId } = req.params;
      const parsed = DataBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!(await chatToChange(deps, req, reply, caller, id))) return reply;
      if (
        !/^[0-9a-f]{2,64}$/.test(artifactId) ||
        !artifactPublished(deps.artifactsDir, id, artifactId)
      ) {
        return reply.code(404).send({ error: 'artifact_not_found', artifactId });
      }
      if ('broken' in parsed.data) {
        await deps.live.dataBroken(id, artifactId, parsed.data.broken);
        return reply.code(200).send({ ok: true });
      }
      return reply.code(200).send({ rev: deps.live.setData(id, artifactId, parsed.data.data) });
    }),
  );

  // Hides artifacts from the Artifacts list, or brings them back with `archived: false`; republishing restores one.
  app.post(
    '/api/chats/:id/artifacts/archive',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      const parsed = ArchiveBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!(await chatToChange(deps, req, reply, caller, req.params.id))) return reply;
      const known = await latestArtifacts(deps.records, req.params.id);
      const unknown = parsed.data.artifactIds.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        return reply.code(404).send({ error: 'artifact_not_found', artifactIds: unknown });
      }
      setArchived(
        deps.artifactsDir,
        req.params.id,
        parsed.data.artifactIds,
        parsed.data.archived,
        (id) => known.get(id)!.updatedAt,
      );
      return reply
        .code(200)
        .send({ ok: true, artifactIds: parsed.data.artifactIds, archived: parsed.data.archived });
    }),
  );
}
