import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, resolve, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ServerApiCall, ServerApiRpc } from '../accountsClient.js';
import { readArtifactData, type ArtifactDataFollower } from '../artifactData.js';
import {
  artifactIdFor,
  htmlPath,
  pinArtifact,
  pinView,
  readArtifact,
  readView,
  toDocument,
  type PublishArtifact,
} from '../artifacts.js';
import {
  ArtifactNotFoundError,
  ownFile,
  pinFile,
  placeForNewFile,
  readPinned,
  type PinnedFile,
} from '../chatFiles.js';
import type { Daemon } from '../chatRunner.js';
import { PadInputError, runPadOp, type PadRequest } from '../pads.js';
import { buildPreviewHtml, previewBytes, previewable } from '../viewFilePreview.js';
import {
  artifact,
  artifactArchive,
  artifactList,
  artifactTemplate,
  linkFile,
  pad,
  view,
  viewFile,
} from '@patch/wire/control';
import { callerChat } from './caller.js';
import { Refusal, askServer, errorMessage, linkFailure, refuse } from './errors.js';
import { asks, open, serverDecides, type RouteKit } from './kit.js';

export interface ArtifactsDeps {
  daemon: Daemon;
  /** Hands a page to the server, which owns the public origin, and resolves with the URL it is served from. */
  publishArtifact: PublishArtifact;
  /** Sends a page the data file it was published with, at each change. */
  artifactData: Pick<ArtifactDataFollower, 'follow'>;
  /** Pad create/update/reply/list over the server link. */
  padRequest: PadRequest;
  /** One REST call to the server over the link; the artifact list and archive state live there. */
  serverApi: ServerApiRpc;
}

/** A missing file is a 404 under the tool's own code, naming the absolute path looked at; any other trouble reading it is the caller's input. */
const fileFailure = (notFoundCode: string, err: unknown): Refusal => {
  if (err instanceof Refusal) return err;
  return err instanceof ArtifactNotFoundError
    ? new Refusal(404, { error: notFoundCode, message: `no file at ${err.message}` })
    : refuse(400, 'invalid_input', err);
};

/** Runs `read`, answering its trouble with `fileFailure`. */
const reading = <T>(notFoundCode: string, read: () => T): T => {
  try {
    return read();
  } catch (err) {
    throw fileFailure(notFoundCode, err);
  }
};

export function registerArtifacts(app: FastifyInstance, kit: RouteKit, deps: ArtifactsDeps): void {
  const { daemon, publishArtifact } = deps;

  const knownChat = (chatId: string) => {
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return state;
  };

  const fileRoots = (chatId: string) => {
    const roots = daemon.chatFileRoots(chatId);
    if (!roots) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return roots;
  };

  /** Showing a file publishes what it holds, so one that is not the chat's own needs a person's leave. */
  const toShow = ({ own, realPath, dev, ino }: PinnedFile) => ({
    uses: own
      ? []
      : [
          {
            action: 'computer.files' as const,
            subject: { computer: daemon.hostId, op: 'read' as const, path: realPath },
          },
        ],
    file: { realPath, dev, ino },
  });

  // The served URL is cached by the client, so an id keyed on the path alone would keep showing
  // the first version of a file rewritten in place. Keying on the content gives each version its
  // own URL, and cards already in the chat keep the version they showed.
  const contentId = (chatId: string, key: string, content: string): string =>
    artifactIdFor(chatId, `${key}\u0000${createHash('sha256').update(content).digest('hex')}`);

  /** The inline preview page of a previewable file; a preview that cannot be built says why and leaves the card intact. */
  const publishPreview = async (
    chatId: string,
    read: (bytes: number) => Buffer,
    name: string,
    path: string,
    idPrefix: string,
    idKey: string,
  ): Promise<{ previewUrl?: string; previewError?: string }> => {
    const ext = extname(name).toLowerCase();
    if (!previewable(ext)) return {};
    try {
      const html = await buildPreviewHtml(read(previewBytes(ext)), ext, name);
      const published = await publishArtifact({
        chatId,
        artifactId: contentId(chatId, `${idPrefix}\u0000${idKey}`, html),
        title: name,
        path,
        html,
      });
      return { previewUrl: published.url };
    } catch (err) {
      return { previewError: errorMessage(err) };
    }
  };

  // patch_artifact: the file is read here (the agent runs here), the server owns the public origin.
  kit.route(
    app,
    artifact,
    asks(({ body: { path, title, data }, req }) => {
      const callerChatId = callerChat(req);
      const roots = fileRoots(callerChatId);
      const { file, live } = reading('artifact_not_found', () => ({
        file: pinArtifact(roots, path),
        // Followed from now on, which no single yes covers, so only ever a file of the chat's own.
        live: data === undefined ? undefined : readArtifactData(roots, data),
      }));
      const { uses, file: pinned } = toShow(file);
      const { relPath } = file;
      const resolvedTitle = title ?? basename(relPath);
      return {
        uses,
        value: { file: pinned, relPath, title: resolvedTitle, data: live },
        run: async () => {
          const html = reading('artifact_not_found', () => readArtifact(file));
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
            if (live) {
              const { absPath } = live;
              await deps.artifactData.follow(
                { chatId: callerChatId, artifactId, absPath },
                live.data,
              );
            }
          } catch (err) {
            throw refuse(502, 'artifact_publish_failed', err);
          }
          daemon.chatEvents.artifact(callerChatId, {
            artifactId,
            title: resolvedTitle,
            url,
            path: relPath,
            ref: { kind: 'artifact', chatId: callerChatId, artifactId },
          });
          // The agent passes its link on to people, so it gets the bare address, which
          // needs sign-in; the in-app signature stays on the card (spec/14 § Artifacts).
          const address = new URL(url, 'http://server').pathname;
          return { ok: true, artifactId, url: address, title: resolvedTitle, path: relPath };
        },
      };
    }),
  );

  // patch_template_*: the server keeps the templates; the files are the chat's own.
  kit.route(
    app,
    artifactTemplate,
    serverDecides(async ({ body, req, attempt }) => {
      const chatId = callerChat(req);
      const roots = fileRoots(chatId);
      const base = '/api/artifact-templates';
      const ask = (call: ServerApiCall): Promise<unknown> =>
        attempt((asking) => askServer(deps.serverApi, { ...call, chatId, ...asking }));
      if (body.op === 'list') {
        const { templates } = (await ask({ method: 'GET', path: base })) as {
          templates: { templateId: string; name: string; used: number; updatedAt: number }[];
        };
        return {
          templates: templates.map(({ templateId, name, used, updatedAt }) => ({
            templateId,
            name,
            used,
            updatedAt,
          })),
        };
      }
      if (body.op === 'save') {
        const page = reading('artifact_not_found', () => {
          const file = ownFile(roots, pinArtifact(roots, body.path));
          return {
            html: toDocument(readArtifact(file), basename(file.relPath)),
            data: body.data === undefined ? null : readArtifactData(roots, body.data).data,
          };
        });
        const saved = (await ask({
          method: 'POST',
          path: base,
          body: {
            chatId,
            name: body.name,
            ...page,
            ...(body.templateId !== undefined ? { templateId: body.templateId } : {}),
          },
        })) as { templateId: string; name: string };
        return { ok: true, templateId: saved.templateId, name: saved.name };
      }
      const at = `${base}/${encodeURIComponent(body.templateId)}`;
      const target = reading('artifact_not_found', () =>
        placeForNewFile(roots, htmlPath(body.path)),
      );
      const dataPathOf = (page: string) => page.replace(/\.html?$/i, '.json');
      for (const at of [target.absPath, dataPathOf(target.absPath)]) {
        if (lstatSync(at, { throwIfNoEntry: false })) {
          throw refuse(409, 'file_exists', `${at} is already there; name another path`);
        }
      }
      const t = (await ask({ method: 'GET', path: at })) as {
        name: string;
        html: string;
        data: unknown;
      };
      mkdirSync(dirname(target.realPath), { recursive: true });
      writeFileSync(target.realPath, t.html, { flag: 'wx' });
      if (t.data !== null) {
        const json = `${JSON.stringify(t.data, null, 2)}\n`;
        writeFileSync(dataPathOf(target.realPath), json, { flag: 'wx' });
      }
      await ask({
        method: 'POST',
        path: `${at}/used`,
        body: { chatId, artifactId: artifactIdFor(chatId, target.relPath) },
      });
      return {
        ok: true,
        name: t.name,
        path: target.absPath,
        ...(t.data !== null ? { data: dataPathOf(target.absPath) } : {}),
      };
    }),
  );

  // The server owns the list and the archived state; these relay its REST routes for the caller's own chat.
  const serverArtifacts = async (
    callerChatId: string,
    call: Parameters<ServerApiRpc>[0],
  ): Promise<unknown> => {
    knownChat(callerChatId);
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
  };
  kit.route(
    app,
    artifactList,
    open(async ({ body: { archived }, req }) => {
      const callerChatId = callerChat(req);
      return serverArtifacts(callerChatId, {
        method: 'GET',
        path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts?saved=true${archived ? '&archived=true' : ''}`,
      });
    }),
  );
  kit.route(
    app,
    artifactArchive,
    open(async ({ body: { artifactIds, restore }, req }) => {
      const callerChatId = callerChat(req);
      return serverArtifacts(callerChatId, {
        method: 'POST',
        path: `/api/chats/${encodeURIComponent(callerChatId)}/artifacts/archive`,
        body: { artifactIds, archived: restore !== true },
      });
    }),
  );

  // Create, update and reply also stamp a Pad card into the chat (a `chat.artifact` whose id is
  // `pad-<padId>`), so the chat always carries a way into the Pad. A collect's evidence is the
  // [Pad] message it delivers, as an editor Send's is.
  kit.route(
    app,
    pad,
    open(async ({ body: { ...input }, req }) => {
      const callerChatId = callerChat(req);
      const state = knownChat(callerChatId);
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
          ref: { kind: 'pad', padId: pad.id },
        });
      }
      return result;
    }),
  );

  // patch_view_* (spec/14 § Views). The server owns the view; this names the calling chat itself
  // (never the model), relays the call and, after a set, stamps a card into the chat (a
  // `chat.artifact` whose id is `view-<id>`).
  kit.route(
    app,
    view,
    open(async ({ body: { ...call }, req }) => {
      const callerChatId = callerChat(req);
      knownChat(callerChatId);
      let ans;
      try {
        ans = await deps.serverApi({
          method: 'POST',
          path: '/api/views/agent',
          body: { ...call, chatId: callerChatId },
        });
      } catch (err) {
        throw linkFailure(err, 502);
      }
      const body = ans.body as { error?: string; id?: string; title?: string } | undefined;
      if (ans.status >= 400) {
        throw new Refusal(ans.status === 409 ? 409 : 400, {
          error: 'view_refused',
          message: body?.error ?? `server answered ${ans.status}`,
        });
      }
      if (call.op === 'set' && body?.id) {
        daemon.chatEvents.artifact(callerChatId, {
          artifactId: `view-${body.id}`,
          title: body.title ?? 'View',
          url: `/views/${body.id}`,
          path: `view:${body.id}`,
          ref: { kind: 'view', chatId: callerChatId, viewId: body.id },
        });
      }
      return ans.body;
    }),
  );

  // view_file puts a file on the USER's screen: the bytes are published to the server and the
  // tool returns a small ack, so an image never enters the model's context. Unlike
  // patch_artifact it stamps no chat.artifact card; it renders inline where the call happened.
  kit.route(
    app,
    viewFile,
    asks(({ body: { file_path: filePath }, req }) => {
      const callerChatId = callerChat(req);
      const roots = fileRoots(callerChatId);
      const file = reading('view_file_not_found', () => pinView(roots, filePath));
      const { uses, file: pinned } = toShow(file);
      const { relPath, absPath, kind } = file;
      const name = basename(relPath);
      return {
        uses,
        value: { file: pinned, relPath },
        run: async () => {
          const { html, raw, imageSize, data } = reading('view_file_not_found', () =>
            readView(file),
          );
          let url: string;
          try {
            // Namespaced away from `patch_artifact`'s id for the same path, so viewing a page
            // never overwrites the artifact card published from it.
            url = (
              await publishArtifact({
                chatId: callerChatId,
                artifactId: contentId(
                  callerChatId,
                  `view_file\u0000${relPath}`,
                  raw?.base64 ?? html ?? '',
                ),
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
            kind === 'file' && data
              ? await publishPreview(
                  callerChatId,
                  () => data,
                  name,
                  relPath,
                  'view_file_preview',
                  relPath,
                )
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
            ...(imageSize ?? {}),
            ...(data ? { size: data.length } : {}),
          };
        },
      };
    }),
  );

  // link_file points the USER at a file on this host's disk, which the desktop app opens from
  // the absolute path. Its preview is published, so one of a file beyond the chat's folders is asked about.
  kit.route(
    app,
    linkFile,
    asks(({ body: { file_path: filePath }, req }) => {
      const callerChatId = callerChat(req);
      knownChat(callerChatId);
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
      // Only a preview reads the file. One that cannot be opened leaves the card, which says why.
      let shown: PinnedFile | undefined;
      let unread: { previewError?: string } = {};
      if (stat.isFile() && previewable(extname(name).toLowerCase())) {
        try {
          shown = pinFile(fileRoots(callerChatId), absPath);
        } catch (err) {
          unread = { previewError: errorMessage(err) };
        }
      }
      const { uses, file } = shown ? toShow(shown) : { uses: [], file: undefined };
      return {
        uses,
        value: { link: absPath, file },
        run: async () => ({
          ok: true,
          linked: true,
          kind: 'link',
          name,
          absPath,
          isDirectory: stat.isDirectory(),
          ...(stat.isFile() ? { size: stat.size } : {}),
          ...unread,
          ...(shown
            ? await publishPreview(
                callerChatId,
                (bytes) => readPinned(shown, bytes),
                name,
                name,
                'link_file_preview',
                absPath,
              )
            : {}),
        }),
      };
    }),
  );
}
