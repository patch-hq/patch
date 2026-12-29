// Pads — the host half (spec/14 § Pads).
//
// The agent's `patch_pad_*` tools run here, where the design's files are. The
// server owns the Pad (its screens, the user's changes, the pictures), so a create or
// an update ships the folder's files over `patch.pad.request` and parks the
// promise until `patch.pad.response` comes back — same shape as
// `ArtifactPublisher`. NO FALLBACK: a path outside the chat folder, an empty
// folder, a downed link or a server-side refusal all raise; nothing pretends.

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { PatchPadResponseEvent } from '@patch/wire';
import { ownFile, pinFile, readPinned, type ChatFileRoots } from './chatFiles.js';
import { escapesFolder } from './pathEscape.js';
import type { LinkPort } from './linkPort.js';
import { PendingRequests } from './pendingRequests.js';

export class PadInputError extends Error {
  override readonly name = 'PadInputError';
}

export interface PadBundleFile {
  path: string;
  base64: string;
}

/**
 * Read `dir` (chat-folder-relative) into the file list a Pad is made of.
 * Dotfiles and node_modules are skipped; an absolute path or a `..` escape is
 * refused, as is a folder with nothing in it, and a file that is not really the chat's own.
 */
export function bundleDir(roots: ChatFileRoots, dir: string): PadBundleFile[] {
  const { folder } = roots;
  if (!dir) throw new PadInputError('dir is required');
  if (isAbsolute(dir))
    throw new PadInputError(`dir must be relative to the chat folder (got ${dir})`);
  const root = resolve(folder, dir);
  const rel = relative(resolve(folder), root);
  if (escapesFolder(rel)) {
    throw new PadInputError(`dir must resolve inside the chat folder (got ${dir})`);
  }
  let st;
  try {
    st = statSync(root);
  } catch {
    throw new PadInputError(`no such folder in the chat folder: ${dir}`);
  }
  if (!st.isDirectory()) throw new PadInputError(`not a folder: ${dir}`);
  const files: PadBundleFile[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      if (!e.isFile()) continue;
      const data = readPinned(ownFile(roots, pinFile(roots, p)));
      files.push({
        path: relative(root, p).split('\\').join('/'),
        base64: data.toString('base64'),
      });
    }
  };
  walk(root);
  if (files.length === 0) throw new PadInputError(`${dir} has no files to put in a Pad`);
  if (!existsSync(join(root, 'index.html')) && !existsSync(join(root, 'pad.json'))) {
    throw new PadInputError(`no index.html or pad.json in ${dir}`);
  }
  return files;
}

export interface PadRequestInput {
  op: 'create' | 'update' | 'reply' | 'list' | 'collect' | 'capture';
  chatId: string;
  padId?: string;
  name?: string;
  app?: string;
  device?: 'desktop' | 'phone';
  files?: PadBundleFile[];
  text?: string;
  surface?: 'web' | 'phone';
}

/** What `control.ts` calls; resolves with the server's `result`. */
export type PadRequest = (input: PadRequestInput) => Promise<unknown>;

export interface PadClientOptions extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  requestTimeoutMs?: number;
  idGen?: () => string;
}

export class PadClient {
  private readonly pending: PendingRequests;

  constructor(opts: PadClientOptions) {
    this.pending = new PendingRequests({
      emit: opts.emit,
      isLinkOnline: opts.isLinkOnline,
      timeoutMs: opts.requestTimeoutMs ?? 60_000,
      idGen: opts.idGen,
    });
  }

  /** Feed a `patch.pad.response` in. True when it matched a waiting request. */
  handleResponse(event: WireEvent): boolean {
    if (event.type !== 'patch.pad.response') return false;
    const parsed = PatchPadResponseEvent.safeParse(event);
    if (!parsed.success) return false;
    return this.pending.settle(parsed.data.requestId, () => {
      if (parsed.data.ok) return parsed.data.result;
      throw new Error(parsed.data.error?.message ?? 'the pad request failed on the server');
    });
  }

  request: PadRequest = (input) =>
    this.pending.send(
      (requestId) => ({ type: 'patch.pad.request', requestId, ...input }) as WireEvent,
      {
        offline: () => new Error('pad: host→server link is offline'),
        timeout: (ms) => new Error(`pad request timed out after ${ms}ms`),
      },
    );
}

export interface SavedCapture {
  id: string;
  surface: string;
  route: string;
  viewport: { width: number; height: number };
  takenAt: number;
  /** Chat-folder-relative folder the files were written to. */
  dir: string;
  /** Chat-folder-relative path of each file. */
  files: string[];
}

/**
 * Write a capture the server returned (`{ meta, files }`) into the chat folder
 * under `captures/<id>/`, so the agent can open the screenshot and build a
 * design from the real markup and stylesheet.
 */
export function saveCapture(folder: string, result: unknown): SavedCapture {
  const r = result as {
    meta?: Omit<SavedCapture, 'dir' | 'files'> & { id: string };
    files?: PadBundleFile[];
  };
  if (!r?.meta || !Array.isArray(r.files)) throw new Error('capture: the server sent no capture');
  const dir = join('captures', r.meta.id);
  mkdirSync(join(folder, dir), { recursive: true });
  const files = r.files.map((f) => {
    const rel = join(dir, f.path);
    if (escapesFolder(relative(resolve(folder), resolve(folder, rel)))) {
      throw new Error(`capture: refusing file path ${f.path}`);
    }
    writeFileSync(join(folder, rel), Buffer.from(f.base64, 'base64'));
    return rel;
  });
  const { id, surface, route, viewport, takenAt } = r.meta;
  return { id, surface, route, viewport, takenAt, dir, files };
}

/** One `patch_pad_*` call for a chat: checks the op's required fields, bundles its folder, asks the server and saves a capture. */
export async function runPadOp(
  request: PadRequest,
  roots: ChatFileRoots,
  input: Omit<PadRequestInput, 'files'> & { dir?: string | undefined },
): Promise<unknown> {
  const { op, padId, name, text, dir, ...rest } = input;
  if (op === 'create' && !name) throw new PadInputError('name is required');
  if ((op === 'update' || op === 'reply' || op === 'collect') && !padId) {
    throw new PadInputError('padId is required');
  }
  if (op === 'reply' && !text) throw new PadInputError('text is required');
  const files = op === 'create' || op === 'update' ? bundleDir(roots, dir ?? '') : undefined;
  const result = await request({
    op,
    ...rest,
    ...(padId !== undefined ? { padId } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(files !== undefined ? { files } : {}),
  });
  return op === 'capture' ? saveCapture(roots.folder, result) : result;
}
