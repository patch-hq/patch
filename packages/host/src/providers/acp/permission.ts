// An ACP agent asks before a tool call. Under bypass every call is allowed, and under accept edits every
// edit inside the chat's folder; anything else goes to the user through Patch's permission flow.

import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { AcpTranslator } from '../../acpTranslate.js';
import { patchHomeFrom } from '../../config.js';
import { reachesHostKeys, real } from '../../keyGuard.js';
import { escapesFolder } from '../../pathEscape.js';
import type { SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';

export type AcpPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions';

type Answer = (r: RequestPermissionResponse) => void;

export const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

const EDITS: ReadonlySet<unknown> = new Set(['edit', 'delete', 'move']);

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
    : { envelopes: [], name: req.toolCall.title ?? 'tool', args: {} };
  o.push(tool.envelopes);
  const guard = { patchHome: patchHomeFrom(process.env), cwd: o.cwd, only: o.patchHomeOnly?.() };
  const named = [
    req.toolCall.rawInput,
    (req.toolCall.locations ?? []).map((l) => l.path),
    // An agent that sends no input says the command in the title.
    { command: req.toolCall.title },
  ];
  if (named.some((input) => reachesHostKeys(tool.name, { input }, guard))) {
    return selected(pick('reject_once', 'reject_always'));
  }
  if (
    mode === 'bypassPermissions' ||
    (mode === 'acceptEdits' && EDITS.has(req.toolCall.kind) && editsInside(o.cwd, req.toolCall))
  )
    return selected(pick('allow_once', 'allow_always'));
  if (!o.ask)
    throw new Error(`${o.label} asked permission and this chat has no way to ask the user`);
  const asked = o.ask({
    tool: tool.name,
    args: tool.args,
    ...(req.toolCall.title ? { description: req.toolCall.title } : {}),
  });
  let release: Answer = () => undefined;
  const abandoned = new Promise<RequestPermissionResponse>((resolve) => {
    release = resolve;
    o.open.add(resolve);
  });
  try {
    return await Promise.race([
      asked.then((verdict) =>
        verdict.approve
          ? selected(
              verdict.sessionAllow
                ? pick('allow_always', 'allow_once')
                : pick('allow_once', 'allow_always'),
            )
          : selected(pick('reject_once', 'reject_always')),
      ),
      abandoned,
    ]);
  } finally {
    o.open.delete(release);
  }
}
