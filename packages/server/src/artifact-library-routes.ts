// The Artifacts page (spec/14 § Artifacts — The library): every artifact, the templates, their
// pictures, and what an agent does with a template.

import { createReadStream, existsSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TEMPLATES, type ArtifactLibrary } from './artifact-library.js';
import { artifactPath, type ArtifactLinks, type LinkQuery } from './artifact-links.js';
import { MAX_DATA_BYTES } from './artifact-live.js';
import { isAgents, isHostSide, isPerson } from './caller/caller.js';
import { safeChatId } from './chat-id.js';
import { called } from './http/authed.js';
import { serveContent } from './http/content.js';
import { localOrigin } from './http/local-origin.js';
import { MEDIA_LINK_WINDOW_MS } from './media-links.js';
import { ThumbDrawer } from './pads/pictures.js';
import type { Roster } from './roster.js';

const MAX_HTML_BYTES = 3 * 1024 * 1024;
const PAGE = 60;
const MAX_ROWS = 1200;
/** A page that keeps changing is not drawn again for each change. */
const KEEP_THUMB_MS = 5 * 60_000;

export interface LibraryRoutesDeps {
  library: ArtifactLibrary;
  links: ArtifactLinks;
  artifactsDir: string;
  roster: Pick<Roster, 'get'>;
}

const SaveBody = z.union([
  // From a surface: an artifact as it is now.
  z.object({ chatId: z.string().min(1), artifactId: z.string().min(1) }).strict(),
  // From an agent, relayed by its host.
  z
    .object({
      chatId: z.string().min(1),
      name: z.string().trim().min(1).max(120),
      html: z.string().min(1).max(MAX_HTML_BYTES),
      data: z.union([z.record(z.unknown()), z.array(z.unknown())]).nullable(),
      templateId: z.string().optional(),
    })
    .strict(),
]);

const UsedBody = z
  .object({ chatId: z.string().min(1), artifactId: z.string().regex(/^[0-9a-f]{2,64}$/) })
  .strict();

const inFolder = (id: string): boolean => id.length > 0 && !/[/\\]|\.\./.test(id);

export function registerLibraryRoutes(app: FastifyInstance, deps: LibraryRoutesDeps): void {
  const { library, links } = deps;
  const drawer = new ThumbDrawer();
  app.addHook('onClose', () => drawer.close());

  const thumbUrl = (chatId: string, artifactId: string): string => {
    // The end of the window after this one, so the browser's copy stays usable.
    const until = (Math.floor(Date.now() / MEDIA_LINK_WINDOW_MS) + 2) * MEDIA_LINK_WINDOW_MS;
    const { pathname, search } = new URL(links.readUrl(chatId, artifactId, until), 'http://x');
    return `${pathname}/thumb${search}&r=${library.drawnAt(chatId, artifactId)}`;
  };
  const templateRow = (t: ReturnType<ArtifactLibrary['templates']>[number], used: number) => ({
    ...t,
    used,
    url: artifactPath(TEMPLATES, t.templateId),
    thumbUrl: thumbUrl(TEMPLATES, t.templateId),
  });

  app.get<{ Querystring: { q?: string; templateId?: string; limit?: string } }>(
    '/api/artifacts',
    async (req) => {
      const q = (req.query.q ?? '').trim().toLowerCase();
      const all = (await library.artifacts()).filter(
        (a) =>
          (q === '' || a.title.toLowerCase().includes(q)) &&
          (req.query.templateId === undefined || a.templateId === req.query.templateId),
      );
      const limit = Math.min(MAX_ROWS, Math.max(1, Number(req.query.limit ?? PAGE) || PAGE));
      return {
        total: all.length,
        artifacts: all.slice(0, limit).map((a) => ({
          ...a,
          url: artifactPath(a.chatId, a.artifactId),
          thumbUrl: thumbUrl(a.chatId, a.artifactId),
        })),
      };
    },
  );

  app.get('/api/artifact-templates', async () => {
    const used = new Map<string, number>();
    for (const { templateId } of await library.artifacts()) {
      if (templateId !== undefined) used.set(templateId, (used.get(templateId) ?? 0) + 1);
    }
    return {
      templates: library.templates().map((t) => templateRow(t, used.get(t.templateId) ?? 0)),
    };
  });

  app.get<{ Params: { id: string } }>('/api/artifact-templates/:id', async (req, reply) => {
    const t = library.template(req.params.id);
    if (!t) return reply.code(404).send({ error: 'template_not_found' });
    return { ...t, ...library.contents(t.templateId) };
  });

  app.post(
    '/api/artifact-templates',
    { bodyLimit: MAX_HTML_BYTES + MAX_DATA_BYTES + 4096 },
    called(async (req, reply, caller) => {
      const parsed = SaveBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      const b = parsed.data;
      const chat = await deps.roster.get(b.chatId);
      if (!chat || !safeChatId(b.chatId)) return reply.code(404).send({ error: 'chat_not_found' });
      const { chatId, hostId, folder } = chat;
      const byAgent = isHostSide(caller) || isAgents(caller);
      const from = { chatId, hostId, folder, ...(byAgent ? { owner: chatId } : {}) };
      if ('html' in b) {
        const was = b.templateId === undefined ? undefined : library.template(b.templateId);
        if (b.templateId !== undefined && !was) {
          return reply
            .code(404)
            .send({ error: 'template_not_found', message: `no template ${b.templateId}` });
        }
        const others = was?.owner !== chatId;
        const may = isAgents(caller) || (isHostSide(caller) ? !others : isPerson(caller));
        if (was && !may) {
          return reply.code(403).send({
            error: 'not_your_template',
            message: `Only the chat that saved "${was.name}" can replace it. Save without templateId to make a new template; the user can delete the old one.`,
          });
        }
        // Another chat allowed to change it does not become the chat that saved it.
        return library.save(was && byAgent && others ? was : from, b);
      }
      const row = (await library.artifacts()).find(
        (a) => a.chatId === b.chatId && a.artifactId === b.artifactId,
      );
      const page = row && library.pageOf(row.chatId, row.artifactId);
      if (!row || !page) return reply.code(404).send({ error: 'artifact_not_found' });
      const saved = library.save(from, { name: row.title, ...page });
      library.madeFrom(row.chatId, row.artifactId, saved.templateId);
      return saved;
    }),
  );

  // An agent took the template into its chat's folder: the page it publishes from there was made from it.
  app.post<{ Params: { id: string } }>('/api/artifact-templates/:id/used', async (req, reply) => {
    const parsed = UsedBody.safeParse(req.body);
    if (!parsed.success || !safeChatId(parsed.data.chatId)) {
      return reply.code(400).send({ error: 'invalid body' });
    }
    if (!library.template(req.params.id)) {
      return reply.code(404).send({ error: 'template_not_found' });
    }
    library.madeFrom(parsed.data.chatId, parsed.data.artifactId, req.params.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/artifact-templates/:id', async (req, reply) =>
    library.remove(req.params.id)
      ? { ok: true }
      : reply.code(404).send({ error: 'template_not_found' }),
  );

  app.get(
    '/api/chats/:chatId/artifact/:artifactId/thumb',
    { logLevel: 'warn' },
    async (
      req: FastifyRequest<{
        Params: { chatId: string; artifactId: string };
        Querystring: LinkQuery;
      }>,
      reply,
    ) => {
      const { chatId, artifactId } = req.params;
      const base = join(deps.artifactsDir, chatId, artifactId);
      if (!inFolder(artifactId) || !existsSync(`${base}.html`)) {
        return reply.code(404).send({ error: 'artifact not found' });
      }
      const access = links.access(req, chatId, artifactId);
      if ('refused' in access) return reply.code(401).send({ error: access.refused });
      const out = `${base}.thumb.jpg`;
      const drawn = existsSync(out) ? statSync(out).mtimeMs : 0;
      if (drawn < library.drawnAt(chatId, artifactId) && Date.now() - drawn > KEEP_THUMB_MS) {
        // A read link, so drawing the page can change nothing on it.
        const link = links.readUrl(chatId, artifactId, Date.now() + 60_000);
        await drawer.draw(`${localOrigin(app)}${link}`, `${out}.tmp.jpg`);
        renameSync(`${out}.tmp.jpg`, out);
      }
      return serveContent(reply, {
        body: createReadStream(out),
        type: 'image/jpeg',
        cacheControl: 'private, max-age=86400',
      });
    },
  );
}
