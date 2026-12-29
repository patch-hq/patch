// An ACP agent asks before a tool call. Under bypass every call is allowed, and under accept edits every
// edit; anything else goes to the user through Patch's permission flow.

import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { AcpTranslator } from '../../acpTranslate.js';
import { patchHomeFrom } from '../../config.js';
import { reachesHostKeys } from '../../keyGuard.js';
import type { SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';

export type AcpPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions';

type Answer = (r: RequestPermissionResponse) => void;

export const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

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
    : { envelopes: [], name: req.toolCall.title ?? 'tool', args: {}, fileChanges: false };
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
  const kind = req.toolCall.kind ?? undefined;
  if (
    mode === 'bypassPermissions' ||
    (mode === 'acceptEdits' && (kind === 'edit' || kind === 'delete' || kind === 'move'))
  )
    return selected(pick('allow_once', 'allow_always'));
  if (!o.ask)
    throw new Error(`${o.label} asked permission and this chat has no way to ask the user`);
  const asked = o.ask({
    tool: tool.name,
    args: tool.args,
    ...(tool.fileChanges ? { fileChanges: true as const } : {}),
    ...(req.toolCall.title ? { description: req.toolCall.title, agentWords: true as const } : {}),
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
