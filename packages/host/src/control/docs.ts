import { readFileSync, statSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, resolve, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MeetingAgentNotesEdit } from '@patch/wire';
import type { ServerApiRpc } from '../accountsClient.js';
import {
  ArtifactInputError,
  MAX_ARTIFACT_BYTES,
  MAX_VIEW_IMAGE_BYTES,
  MAX_VIEW_PDF_BYTES,
  MAX_VIEW_VIDEO_BYTES,
  MAX_VIEW_FILE_BYTES,
  artifactIdFor,
  resolveArtifactPath,
  resolveViewFilePath,
  toDocument,
  type PublishArtifact,
  type ViewFileKind,
} from '../artifacts.js';
import type { Daemon } from '../chatRunner.js';
import { imageSize } from '../imageSize.js';
import { PadInputError, bundleDir, saveCapture, type PadRequest } from '../pads.js';
import { buildPreviewHtml, previewable } from '../viewFilePreview.js';
import { Refusal, errorMessage, linkFailure, parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface DocsDeps {
  daemon: Daemon;
  /** Hands a page to the server, which owns the public origin, and resolves with the URL it is served from. */
  publishArtifact: PublishArtifact;
  /** Pad create/update/reply/list over the server link (spec/14 § Pads). */
  padRequest: PadRequest;
  /** The chat agent changing its meeting's notes; returns the chip label. */
  meetingAgentEdit: (chatId: string, edit: MeetingAgentNotesEdit) => string;
  /** One REST call to the server over the link; the artifact list and archive state live there. */
  serverApi: ServerApiRpc;
}

type DocOutcome<V> = { ok: true; value: V } | { ok: false; code: string; message: string };

// spec/14 § Document editor, step 2 of 3. `path` is relative to the calling
// chat's own folder — the MCP child bakes `chatId` from PATCH_CHAT_ID, so
// these three always act on the calling chat, never another one.
const DocSuggestBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    find: z.string().min(1),
    replace: z.string(),
  })
  .strict();
const DocCommentBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    anchor: z.string(),
    text: z.string().min(1),
  })
  .strict();
const DocReplyBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    threadId: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();

// Word import/export (spec/14 § Document editor, step 3 of 3).
const DocConvertBody = z.object({ chatId: z.string().min(1), path: z.string().min(1) }).strict();
const DocExportBody = z
  .object({
    chatId: z.string().min(1),
    path: z.string().min(1),
    format: z.enum(['docx', 'pdf', 'md']),
  })
  .strict();

// patch_artifact (spec/14 § Artifacts). `path` is chat-folder-relative; the
// resolver rejects escapes and non-HTML files.
const PadBody = z
  .object({
    op: z.enum(['create', 'update', 'reply', 'list', 'collect', 'capture']),
    surface: z.enum(['web', 'phone']).optional(),
    callerChatId: z.string().min(1),
    /** Chat-folder-relative folder holding the Pad's screens (create/update). */
    dir: z.string().min(1).optional(),
    padId: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    app: z.string().min(1).optional(),
    device: z.enum(['desktop', 'phone']).optional(),
    text: z.string().min(1).optional(),
  })
  .strict();

const ArtifactBody = z
  .object({
    path: z.string().min(1),
    title: z.string().min(1).optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// patch_artifact_list / patch_artifact_archive: the caller's own chat only.
const ArtifactListBody = z
  .object({ archived: z.boolean().optional(), callerChatId: z.string().min(1) })
  .strict();
const ArtifactArchiveBody = z
  .object({
    artifactIds: z.array(z.string().min(1)).min(1).max(1000),
    restore: z.boolean().optional(),
    callerChatId: z.string().min(1),
  })
  .strict();

// view_file (spec/14 § Tool calls). `file_path` may be absolute or
// chat-folder-relative; the resolver rejects anything outside the chat folder
// and the chat's own config dir.
const ViewFileBody = z
  .object({
    file_path: z.string().min(1),
    callerChatId: z.string().min(1),
  })
  .strict();

// link_file: a pointer to a file anywhere on this host's disk. Unlike view_file
// nothing is read or published, so there is no chat-folder boundary: the card
// only offers to open it on the machine the host runs on.
const LinkFileBody = z
  .object({
    file_path: z.string().min(1),
    callerChatId: z.string().min(1),
  })
  .strict();

export function registerDocs(app: FastifyInstance, kit: RouteKit, deps: DocsDeps): void {
  const { daemon } = deps;
  const { logged } = kit;
  // spec/14 § Document editor, step 2 of 3 — the agent-side doc tools (mcp.ts).
  // Each host method returns `{ok:true,value}|{ok:false,code,message}` rather than
  // throwing, so a route is the call plus a status-code mapping.
  const docErrorStatus = (code: string): number =>
    code === 'chat_not_found' || code === 'not_found'
      ? 404
      : code === 'path_escape' || code === 'conflict'
        ? 409
        : code === 'invalid'
          ? 400
          : code === 'browser_missing'
            ? 503
            : 500;
  const docRoute = <S extends z.ZodType<{ chatId: string }>, V>(
    name: string,
    schema: S,
    run: (input: z.infer<S>) => DocOutcome<V> | Promise<DocOutcome<V>>,
    present: (value: V) => unknown = (value) => value,
  ): void => {
    app.post(`/internal/doc/${name}`, async (req) => {
      const input = parse(schema, req.body);
      const { chatId } = input;
      return logged(
        { tool: `patch_doc_${name}`, callerChatId: chatId, targetChatId: chatId },
        async () => {
          const result = await run(input);
          if (!result.ok) throw refuse(docErrorStatus(result.code), result.code, result.message);
          return present(result.value);
        },
      );
    });
  };
  docRoute('suggest', DocSuggestBody, (i) =>
    daemon.docs.suggest(i.chatId, i.path, i.find, i.replace),
  );
  docRoute('comment', DocCommentBody, (i) =>
    daemon.docs.agentComment(i.chatId, i.path, i.anchor, i.text),
  );
  docRoute('reply', DocReplyBody, (i) =>
    daemon.docs.agentReply(i.chatId, i.path, i.threadId, i.text),
  );
  // Word import/export (spec/14 § Document editor, step 3 of 3) — agent tool path.
  docRoute('convert', DocConvertBody, (i) => daemon.docs.convertDocx(i.chatId, i.path));
  // The agent tool returns path + warnings only, not the bytes (mcp.ts) —
  // no point shipping base64 binary content through the socket just to
  // discard it immediately after.
  docRoute(
    'export',
    DocExportBody,
    (i) => daemon.docs.exportDoc(i.chatId, i.path, i.format),
    (value) => ({ path: value.path, warnings: value.warnings }),
  );

  // patch_artifact — publish an HTML file from the chat folder as a page the
  // user can open (spec/14 § Artifacts). Reads the file host-side (Claude
  // runs here), ships it to the server (which owns the public origin), then
  // stamps a slim `chat.artifact` into the chat's stream.
  app.post('/internal/artifact', async (req) => {
    const { path, title, callerChatId } = parse(ArtifactBody, req.body);
    const state = daemon.chatState.get(callerChatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    return logged({ tool: 'patch_artifact', callerChatId }, async () => {
      let relPath: string;
      let html: string;
      try {
        const resolved = resolveArtifactPath(state.folder, path);
        relPath = resolved.relPath;
        const stat = statSync(resolved.absPath);
        if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${path}`);
        if (stat.size > MAX_ARTIFACT_BYTES) {
          throw new ArtifactInputError(
            `artifact is ${stat.size} bytes — the limit is ${MAX_ARTIFACT_BYTES}`,
          );
        }
        html = readFileSync(resolved.absPath, 'utf8');
        if (html.trim().length === 0) {
          throw new ArtifactInputError(`artifact file is empty: ${path}`);
        }
      } catch (err) {
        const notFound =
          (err as NodeJS.ErrnoException).code === 'ENOENT' ||
          (err as NodeJS.ErrnoException).code === 'ENOTDIR';
        throw notFound
          ? new Refusal(404, {
              error: 'artifact_not_found',
              message: `file not found in the chat folder: ${path}`,
            })
          : refuse(400, 'invalid_input', err);
      }
      const resolvedTitle = title ?? basename(relPath);
      const artifactId = artifactIdFor(callerChatId, relPath);
      let url: string;
      try {
        const published = await deps.publishArtifact({
          chatId: callerChatId,
          artifactId,
          title: resolvedTitle,
          path: relPath,
          html: toDocument(html, resolvedTitle),
        });
        url = published.url;
      } catch (err) {
        throw refuse(502, 'artifact_publish_failed', err);
      }
      daemon.chatEvents.artifact(callerChatId, {
        artifactId,
        title: resolvedTitle,
        url,
        path: relPath,
      });
      return { ok: true, artifactId, url, title: resolvedTitle, path: relPath };
    });
  });

  // patch_artifact_list / patch_artifact_archive — the server owns the list
  // and the archived state, so both are the chat's own REST routes relayed over
  // the link. Only the caller's own chat is reachable.
  const serverArtifacts = async (
    tool: string,
    callerChatId: string,
    call: Parameters<ServerApiRpc>[0],
  ): Promise<unknown> => {
    return logged({ tool, callerChatId }, async () => {
      let ans;
      try {
        ans = await deps.serverApi(call);
      } catch (err) {
        throw linkFailure(err, 502);
      }
      if (ans.status >= 400) {
        throw new Refusal(ans.status, {
          error: 'artifact_request_failed',
          message: typeof ans.body === 'string' ? ans.body : JSON.stringify(ans.body),
        });
      }
      return ans.body;
    });
  };
  app.post('/internal/artifact-list', async (req) => {
    const { archived, callerChatId } = parse(ArtifactListBody, req.body);
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    return serverArtifacts('patch_artifact_list', callerChatId, {
      method: 'GET',
      path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts${archived ? '?archived=true' : ''}`,
    });
  });
  app.post('/internal/artifact-archive', async (req) => {
    const { artifactIds, restore, callerChatId } = parse(ArtifactArchiveBody, req.body);
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    return serverArtifacts('patch_artifact_archive', callerChatId, {
      method: 'POST',
      path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts/archive`,
      body: { artifactIds, archived: restore !== true },
    });
  });

  // patch_pad_* — design spaces the user edits (spec/14 § Pads). The host reads the
  // folder (Claude runs here) and the server owns the Pad. Create, update and
  // reply also stamp a Pad card into the chat (a `chat.artifact` whose id is
  // `pad-<padId>`), so the chat always carries a way into the Pad.
  app.post('/internal/pad', async (req) => {
    const input = parse(PadBody, req.body);
    const { op, callerChatId, dir, padId, name, app: appName, device, text, surface } = input;
    const state = daemon.chatState.get(callerChatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    return logged({ tool: `patch_pad_${op}`, callerChatId }, async () => {
      let result: unknown;
      try {
        if (op === 'create' && !name) throw new PadInputError('name is required');
        if ((op === 'update' || op === 'reply' || op === 'collect') && !padId)
          throw new PadInputError('padId is required');
        if (op === 'reply' && !text) throw new PadInputError('text is required');
        const files =
          op === 'create' || op === 'update' ? bundleDir(state.folder, dir ?? '') : undefined;
        result = await deps.padRequest({
          op,
          chatId: callerChatId,
          ...(padId !== undefined ? { padId } : {}),
          ...(name !== undefined ? { name } : {}),
          ...(appName !== undefined ? { app: appName } : {}),
          ...(device !== undefined ? { device } : {}),
          ...(files !== undefined ? { files } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(surface !== undefined ? { surface } : {}),
        });
        if (op === 'capture') result = saveCapture(state.folder, result);
      } catch (err) {
        throw err instanceof PadInputError
          ? refuse(400, 'invalid_input', err)
          : refuse(502, 'pad_failed', err);
      }
      // A collect's evidence is the [Pad] message it delivers, as an editor Send's is.
      if (op === 'create' || op === 'update' || op === 'reply') {
        const pad = result as { id: string; name: string };
        daemon.chatEvents.artifact(callerChatId, {
          artifactId: `pad-${pad.id}`,
          title: pad.name,
          url: `/pads/${pad.id}`,
          path: `pad:${pad.id}`,
        });
      }
      return result;
    });
  });

  // patch_meeting_notes — the agent adds to or edits the notes of the meeting
  // running in its own chat. A refusal (no meeting, unknown point, a figure with
  // no source) goes back to the agent as the error.
  app.post('/internal/meeting-notes', async (req) => {
    const body = req.body as { callerChatId?: unknown; edit?: unknown };
    const parsed = MeetingAgentNotesEdit.safeParse(body?.edit);
    if (typeof body?.callerChatId !== 'string' || !parsed.success) {
      throw refuse(
        400,
        'invalid_input',
        parsed.success ? 'callerChatId is required' : parsed.error.message,
      );
    }
    const { callerChatId } = body;
    return logged({ tool: 'patch_meeting_notes', callerChatId }, () => {
      try {
        return { ok: true, changed: deps.meetingAgentEdit(callerChatId, parsed.data) };
      } catch (err) {
        throw refuse(409, 'meeting_edit_failed', err);
      }
    });
  });

  // view_file — put a file on the USER's screen (spec/14 § Tool calls).
  //
  // The distinction from Read is who the bytes are for: Read feeds Claude,
  // this feeds the user. So the file is published as a page (same server-side store
  // and sandboxed origin as an artifact) and the tool hands back only a small
  // ack naming where it went — the image never enters the model's context.
  // Unlike patch_artifact it does NOT stamp a chat.artifact card: the point is
  // that it renders inline where the call happened.
  app.post('/internal/view_file', async (req) => {
    const { file_path: filePath, callerChatId } = parse(ViewFileBody, req.body);
    const state = daemon.chatState.get(callerChatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    return logged({ tool: 'view_file', callerChatId }, async () => {
      let relPath: string;
      let absPath: string;
      let kind: ViewFileKind;
      let size: { width: number; height: number } | undefined;
      let html: string | undefined;
      let raw: { contentType: string; base64: string; filename?: string } | undefined;
      let fileBytes: number | undefined;
      try {
        const configDir = daemon.chatConfigDir(callerChatId);
        const resolved = resolveViewFilePath(state.folder, filePath, configDir ? [configDir] : []);
        relPath = resolved.relPath;
        absPath = resolved.absPath;
        kind = resolved.kind;
        const stat = statSync(absPath);
        if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${filePath}`);
        // Everything but a page is served byte-for-byte with its own content-type,
        // NOT wrapped in an HTML page: an `<img>`, `<video>` or audio player needs
        // real bytes at its `src`, the browser's PDF viewer will not start inside
        // the sandboxed frame a wrapper page always is, and a file is offered as a
        // download under its own name.
        const limits: Record<ViewFileKind, [label: string, max: number]> = {
          image: ['image', MAX_VIEW_IMAGE_BYTES],
          pdf: ['pdf', MAX_VIEW_PDF_BYTES],
          audio: ['audio', MAX_VIEW_PDF_BYTES],
          video: ['video', MAX_VIEW_VIDEO_BYTES],
          file: ['file', MAX_VIEW_FILE_BYTES],
          html: ['page', MAX_ARTIFACT_BYTES],
        };
        const [label, max] = limits[kind];
        if (stat.size > max) {
          throw new ArtifactInputError(`${label} is ${stat.size} bytes — the limit is ${max}`);
        }
        if (kind === 'html') {
          const source = readFileSync(absPath, 'utf8');
          if (source.trim().length === 0) {
            throw new ArtifactInputError(`file is empty: ${filePath}`);
          }
          html = toDocument(source, basename(relPath));
        } else {
          const bytes = readFileSync(absPath);
          raw = {
            contentType: resolved.mime,
            base64: bytes.toString('base64'),
            filename: basename(relPath),
          };
          // The ack carries a picture's real size so the chat can reserve its box
          // before the <img> loads; otherwise the transcript reflows as each lands.
          if (kind === 'image') size = imageSize(bytes);
          if (kind === 'video' || kind === 'file') fileBytes = stat.size;
        }
      } catch (err) {
        const notFound =
          (err as NodeJS.ErrnoException).code === 'ENOENT' ||
          (err as NodeJS.ErrnoException).code === 'ENOTDIR';
        throw notFound
          ? new Refusal(404, {
              error: 'view_file_not_found',
              message: `file not found in the chat folder: ${filePath}`,
            })
          : refuse(400, 'invalid_input', err);
      }

      // Namespaced away from `patch_artifact`'s id for the same path, so viewing
      // a page never overwrites the artifact card published from it.
      const name = basename(relPath);
      let url: string;
      try {
        const published = await deps.publishArtifact({
          chatId: callerChatId,
          artifactId: artifactIdFor(callerChatId, `view_file\u0000${relPath}`),
          title: name,
          path: relPath,
          ...(html !== undefined ? { html } : {}),
          ...(raw !== undefined ? { raw } : {}),
        });
        url = published.url;
      } catch (err) {
        throw refuse(502, 'view_file_publish_failed', err);
      }

      // A downloadable file also gets an inline preview page, published under its
      // own id. A previewable file whose page cannot be built still succeeds as a
      // download card, but the ack says why there is no preview.
      const preview =
        kind === 'file'
          ? await publishPreview(callerChatId, absPath, name, relPath, 'view_file_preview', relPath)
          : {};
      return {
        ok: true,
        shown: true,
        kind,
        url,
        name,
        path: relPath,
        // Where the file sits on this host: the desktop app opens it from here.
        absPath,
        ...preview,
        ...(size ?? {}),
        ...(fileBytes !== undefined ? { size: fileBytes } : {}),
      };
    });
  });

  /** The inline preview page of a previewable file; a preview that cannot be built says why and leaves the card intact. */
  const publishPreview = async (
    chatId: string,
    absPath: string,
    name: string,
    path: string,
    idPrefix: string,
    idKey: string,
  ): Promise<{ previewUrl?: string; previewError?: string }> => {
    const ext = extname(absPath).toLowerCase();
    if (!previewable(ext)) return {};
    try {
      const published = await deps.publishArtifact({
        chatId,
        artifactId: artifactIdFor(chatId, `${idPrefix}\u0000${idKey}`),
        title: name,
        path,
        html: await buildPreviewHtml(absPath, ext, name),
      });
      return { previewUrl: published.url };
    } catch (err) {
      return { previewError: err instanceof Error ? err.message : String(err) };
    }
  };

  // link_file — point the USER at a file that lives on this host's disk, wherever
  // it is. Nothing is read, copied or published: the ack is the name, absolute
  // path and size, and the desktop app opens it from there (open file / show in
  // folder) when its own host owns the chat. A missing path is a loud 404.
  app.post('/internal/link_file', async (req) => {
    const { file_path: filePath, callerChatId } = parse(LinkFileBody, req.body);
    if (!daemon.chatState.get(callerChatId)) {
      throw refuse(404, 'chat_not_found', `chat not found: ${callerChatId}`);
    }
    return logged({ tool: 'link_file', callerChatId }, async () => {
      const expanded =
        filePath === '~' || filePath.startsWith('~/')
          ? join(homedir(), filePath.slice(1))
          : filePath;
      if (!isAbsolute(expanded)) {
        throw refuse(
          400,
          'invalid_input',
          `link_file needs an absolute path (or one starting with ~/): ${filePath}`,
        );
      }
      const absPath = resolve(expanded);
      let stat: Stats;
      try {
        stat = statSync(absPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        throw code === 'ENOENT' || code === 'ENOTDIR'
          ? refuse(404, 'link_file_not_found', `nothing at ${absPath}`)
          : refuse(400, 'invalid_input', `cannot read ${absPath}: ${errorMessage(err)}`);
      }
      // A previewable file also gets the same inline preview page a view_file
      // card has, published from here (the file is on this host's disk).
      const name = basename(absPath);
      const preview = stat.isFile()
        ? await publishPreview(callerChatId, absPath, name, name, 'link_file_preview', absPath)
        : {};
      return {
        ok: true,
        linked: true,
        kind: 'link',
        name,
        absPath,
        isDirectory: stat.isDirectory(),
        ...(stat.isFile() ? { size: stat.size } : {}),
        ...preview,
      };
    });
  });
}
