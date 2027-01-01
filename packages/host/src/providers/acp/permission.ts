// An ACP agent asks before a tool call. Under bypass every call is allowed, and under accept edits every
// edit inside the chat's folder; anything else goes to the user through Patch's permission flow. The agent
// is only ever allowed the one call, so that it asks about the next and each is checked here.

import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { AcpTranslator } from '../../acpTranslate.js';
import { patchHomeFrom } from '../../config.js';
import { reaches } from '../../keyGuard.js';
import { escapesFolder } from '../../pathEscape.js';
import { real } from '../../realPlace.js';
import type { SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';
import type { Family } from '../../permission/access.js';
import { reachOf, type Reach } from '../../toolReach.js';

export type AcpPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions';

type Answer = (r: RequestPermissionResponse) => void;

export const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

const EDITS: ReadonlySet<unknown> = new Set(['edit', 'delete', 'move']);

/** What a call of this kind is, as a chat can be let do all of it: the agent's own name for it says nothing. */
const familyOf = (kind: unknown): Family | undefined =>
  EDITS.has(kind)
    ? 'edit.file'
    : kind === 'execute'
      ? 'command.run'
      : kind === 'fetch'
        ? 'web.open'
        : undefined;
const CHANGES_NOTHING: ReadonlySet<unknown> = new Set([
  'read',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
]);

/**
 * What the call reaches, by its kind, which the protocol fixes, and not by its name, which the agent words: one
 * of no kind that is known to change nothing may change every file it names.
 */
function reachOfCall(call: RequestPermissionRequest['toolCall'], args: unknown): Reach {
  const diffs = (call.content ?? []).flatMap((c) => (c.type === 'diff' ? [c.path] : []));
  const said = [
    call.rawInput,
    // What it said of the call before asking about it.
    args,
    (call.locations ?? []).map((l) => l.path),
    diffs,
    // An agent that sends no input says the command in the title.
    { command: call.title },
  ];
  const reach = reachOf(said, diffs.length > 0 || !CHANGES_NOTHING.has(call.kind));
  // One that names no folder searches the chat's.
  return call.kind === 'search' ? { ...reach, searches: ['.', ...(reach.opens ?? [])] } : reach;
}

/**
 * Whether every file the call says it changes is in `folder`. A link is judged as itself and as what
 * it leads to, since an edit may replace the one or write the other. A call that does not say what it
 * changes, or a move that does not give both its ends, is not known to be inside.
 */
function editsInside(folder: string, call: RequestPermissionRequest['toolCall']): boolean {
  const said = (call.locations ?? []).map((l) => l.path);
  if (said.length < (call.kind === 'move' ? 2 : 1) || !said.every((p) => isAbsolute(p))) {
    return false;
  }
  const shown = (call.content ?? []).flatMap((c) => (c.type === 'diff' ? [c.path] : []));
  const root = real(folder);
  return [...said, ...shown].every((named) => {
    const path = resolve(folder, named);
    return [join(real(dirname(path)), basename(path)), real(path)].every((at) => {
      const within = relative(root, at);
      return within !== '' && !escapesFolder(within);
    });
  });
}

export async function answerPermission(o: {
  req: RequestPermissionRequest;
  label: string;
  mode: AcpPermissionMode;
  cwd: string;
  patchHomeOnly?: SdkRunOptions['patchHomeOnly'];
  translator: AcpTranslator | undefined;
  push(envelopes: SdkEnvelope[]): void;
  ask: SdkRunOptions['onPermissionRequest'];
  /** Asks the user has not answered: a stop answers them all as cancelled. */
  open: Set<Answer>;
  /** What the user has allowed for as long as this agent process runs. */
  allowed: { has(tool: string): boolean; add(tool: string): void };
}): Promise<RequestPermissionResponse> {
  const { req, mode } = o;
  const pick = (...kinds: string[]): string | undefined => {
    for (const kind of kinds) {
      const found = req.options.find((x) => x.kind === kind);
      if (found) return found.optionId;
    }
    return undefined;
  };
  const selected = (optionId: string | undefined): RequestPermissionResponse =>
    optionId === undefined ? CANCELLED : { outcome: { outcome: 'selected', optionId } };
  const tool = o.translator
    ? o.translator.ensureTool(req.toolCall)
    : { envelopes: [], name: req.toolCall.title ?? 'tool', args: {}, fileChanges: false };
  o.push(tool.envelopes);
  const guard = { patchHome: patchHomeFrom(process.env), cwd: o.cwd, only: o.patchHomeOnly };
  if (reaches(reachOfCall(req.toolCall, tool.args), guard)) {
    return selected(pick('reject_once', 'reject_always'));
  }
  const once = pick('allow_once');
  if (once === undefined) {
    const content = `${o.label} was refused "${tool.name}": it offers no way to allow one call without allowing more.`;
    o.push([{ type: 'system', content }]);
    return selected(pick('reject_once', 'reject_always'));
  }
  // The card says "Allow all <tool> this session". The agent words the name, so the kind is held to as well.
  const asTool = JSON.stringify([tool.name, req.toolCall.kind ?? null]);
  if (
    mode === 'bypassPermissions' ||
    o.allowed.has(asTool) ||
    (mode === 'acceptEdits' && EDITS.has(req.toolCall.kind) && editsInside(o.cwd, req.toolCall))
  )
    return selected(once);
  if (!o.ask)
    throw new Error(`${o.label} asked permission and this chat has no way to ask the user`);
  const asked = o.ask({
    // Marked as the agent's, so that no name it words is one Patch gives a card or an answer of its own.
    tool: `${o.label}: ${tool.name}`,
    args: tool.args,
    callId: req.toolCall.toolCallId,
    ...(tool.fileChanges ? { fileChanges: true as const } : {}),
    ...(familyOf(req.toolCall.kind) ? { family: familyOf(req.toolCall.kind)! } : {}),
    ...(req.toolCall.title ? { description: req.toolCall.title, agentWords: true as const } : {}),
  });
  let release: Answer = () => undefined;
  const abandoned = new Promise<RequestPermissionResponse>((resolve) => {
    release = resolve;
    o.open.add(resolve);
  });
  try {
    return await Promise.race([
      asked.then((verdict) => {
        if (!verdict.approve) return selected(pick('reject_once', 'reject_always'));
        if (verdict.sessionAllow) o.allowed.add(asTool);
        return selected(once);
      }),
      abandoned,
    ]);
  } finally {
    o.open.delete(release);
  }
}
