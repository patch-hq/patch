import { statSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, resolve, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ServerApiRpc } from '../accountsClient.js';
import {
  ArtifactNotFoundError,
  artifactIdFor,
  readArtifactSource,
  readViewFile,
  toDocument,
  type PublishArtifact,
} from '../artifacts.js';
import type { Daemon } from '../chatRunner.js';
import { PadInputError, runPadOp, type PadRequest } from '../pads.js';
import { buildPreviewHtml, previewable } from '../viewFilePreview.js';
import { Refusal, errorMessage, linkFailure, parse, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface ArtifactsDeps {
  daemon: Daemon;
  /** Hands a page to the server, which owns the public origin, and resolves with the URL it is served from. */
  publishArtifact: PublishArtifact;
  /** Pad create/update/reply/list over the server link. */
  padRequest: PadRequest;
  /** One REST call to the server over the link; the artifact list and archive state live there. */
  serverApi: ServerApiRpc;
}

// Key order is the order a bad request's validation message lists its missing fields in.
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

/** `view_file` takes a path inside the chat folder (or the chat's own config dir); `link_file` any path on this host's disk, since nothing is read or published. */
const FileBody = z
  .object({ file_path: z.string().min(1), callerChatId: z.string().min(1) })
  .strict();

/** A missing file is a 404 under the tool's own code; any other trouble reading it is the caller's input. */
const fileFailure = (notFoundCode: string, err: unknown): Refusal =>
  err instanceof ArtifactNotFoundError
    ? new Refusal(404, {
        error: notFoundCode,
        message: `file not found in the chat folder: ${err.message}`,
      })
    : refuse(400, 'invalid_input', err);

export function registerArtifacts(app: FastifyInstance, kit: RouteKit, deps: ArtifactsDeps): void {
  const { daemon, publishArtifact } = deps;
  const { logged } = kit;

  const callerChat = (chatId: string) => {
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return state;
  };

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
      const published = await publishArtifact({
        chatId,
        artifactId: artifactIdFor(chatId, `${idPrefix}\u0000${idKey}`),
        title: name,
        path,
        html: await buildPreviewHtml(absPath, ext, name),
      });
      return { previewUrl: published.url };
    } catch (err) {
      return { previewError: errorMessage(err) };
    }
  };

  // patch_artifact: the file is read here (the agent runs here), the server owns the public origin.
  app.post('/internal/artifact', async (req) => {
    const { path, title, callerChatId } = parse(ArtifactBody, req.body);
    const state = callerChat(callerChatId);
    return logged({ tool: 'patch_artifact', callerChatId }, async () => {
      let source: ReturnType<typeof readArtifactSource>;
      try {
        source = readArtifactSource(state.folder, path);
      } catch (err) {
        throw fileFailure('artifact_not_found', err);
      }
      const { relPath, html } = source;
      const resolvedTitle = title ?? basename(relPath);
      const artifactId = artifactIdFor(callerChatId, relPath);
      let url: string;
      try {
        url = (
          await publishArtifact({
            chatId: callerChatId,
            artifactId,
            title: resolvedTitle,
            path: relPath,
            html: toDocument(html, resolvedTitle),
          })
        ).url;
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

  // The server owns the list and the archived state; these relay its REST routes for the caller's own chat.
  const serverArtifacts = (
    tool: string,
    callerChatId: string,
    call: Parameters<ServerApiRpc>[0],
  ): Promise<unknown> => {
    callerChat(callerChatId);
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
    return serverArtifacts('patch_artifact_list', callerChatId, {
      method: 'GET',
      path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts${archived ? '?archived=true' : ''}`,
    });
  });
  app.post('/internal/artifact-archive', async (req) => {
    const { artifactIds, restore, callerChatId } = parse(ArtifactArchiveBody, req.body);
    return serverArtifacts('patch_artifact_archive', callerChatId, {
      method: 'POST',
      path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts/archive`,
      body: { artifactIds, archived: restore !== true },
    });
  });

  // Create, update and reply also stamp a Pad card into the chat (a `chat.artifact` whose id is
  // `pad-<padId>`), so the chat always carries a way into the Pad. A collect's evidence is the
  // [Pad] message it delivers, as an editor Send's is.
  app.post('/internal/pad', async (req) => {
    const { callerChatId, ...input } = parse(PadBody, req.body);
    const state = callerChat(callerChatId);
    return logged({ tool: `patch_pad_${input.op}`, callerChatId }, async () => {
      let result: unknown;
      try {
        result = await runPadOp(deps.padRequest, state.folder, { ...input, chatId: callerChatId });
      } catch (err) {
        throw err instanceof PadInputError
          ? refuse(400, 'invalid_input', err)
          : refuse(502, 'pad_failed', err);
      }
      if (input.op === 'create' || input.op === 'update' || input.op === 'reply') {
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

  // view_file puts a file on the USER's screen: the bytes are published to the server and the
  // tool returns a small ack, so an image never enters the model's context. Unlike
  // patch_artifact it stamps no chat.artifact card; it renders inline where the call happened.
  app.post('/internal/view_file', async (req) => {
    const { file_path: filePath, callerChatId } = parse(FileBody, req.body);
    const state = callerChat(callerChatId);
    return logged({ tool: 'view_file', callerChatId }, async () => {
      let file: ReturnType<typeof readViewFile>;
      try {
        const configDir = daemon.chatConfigDir(callerChatId);
        file = readViewFile(state.folder, filePath, configDir ? [configDir] : []);
      } catch (err) {
        throw fileFailure('view_file_not_found', err);
      }
      const { relPath, absPath, kind, html, raw } = file;
      const name = basename(relPath);
      let url: string;
      try {
        // Namespaced away from `patch_artifact`'s id for the same path, so viewing a page
        // never overwrites the artifact card published from it.
        url = (
          await publishArtifact({
            chatId: callerChatId,
            artifactId: artifactIdFor(callerChatId, `view_file\u0000${relPath}`),
            title: name,
            path: relPath,
            ...(html !== undefined ? { html } : {}),
            ...(raw !== undefined ? { raw } : {}),
          })
        ).url;
      } catch (err) {
        throw refuse(502, 'view_file_publish_failed', err);
      }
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
        absPath,
        ...preview,
        ...(file.imageSize ?? {}),
        ...(file.fileBytes !== undefined ? { size: file.fileBytes } : {}),
      };
    });
  });

  // link_file points the USER at a file on this host's disk: nothing is read, copied or
  // published, and the desktop app opens it from the absolute path.
  app.post('/internal/link_file', async (req) => {
    const { file_path: filePath, callerChatId } = parse(FileBody, req.body);
    callerChat(callerChatId);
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
