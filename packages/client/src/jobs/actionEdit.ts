// Edits to a job's action. The action is a union of four shapes with
// overlapping optional fields, so every edit goes through here: it keeps the
// fields the editor does not show (they are in the spread) and drops a key
// rather than writing a default, because the wire's actions are strict and
// absent means the default.

import { permissionModesFor } from '@patch/wire';
import type { JobAction } from '@patch/wire/jobs';
import type { JobDraft } from './draft.js';
import { followPlace } from './gate.js';

/** Set `fields` on `value`; an `undefined` value removes the key. */
export function setFields<T extends object>(value: T, fields: Record<string, unknown>): T {
  const next = { ...value } as Record<string, unknown>;
  for (const [key, field] of Object.entries(fields)) {
    if (field === undefined) delete next[key];
    else next[key] = field;
  }
  return next as T;
}

export const setActionFields = (action: JobAction, fields: Record<string, unknown>): JobAction =>
  setFields(action, fields);

/** Edit the action. A check that sat where the action did goes with it when the host or folder changes. */
export const withAction = (draft: JobDraft, fields: Record<string, unknown>): JobDraft =>
  followPlace(draft, { ...draft, action: setActionFields(draft.action, fields) });

/** What the "Chat" select offers. `script` is not a chat mode: it is the other half of "What". */
export type ChatMode = 'spawn' | 'same' | 'item' | 'existing';

export function chatModeOf(action: JobAction): ChatMode {
  switch (action.type) {
    case 'continue':
      return action.key !== undefined ? 'item' : 'same';
    case 'message':
      return 'existing';
    default:
      return 'spawn';
  }
}

/**
 * Move to another way of choosing the chat, keeping the prompt, skill and
 * whatever else the new shape can hold. `where` places a chat when the old
 * shape had none (coming from `message`, which has no folder of its own).
 */
export const withChatMode = (
  draft: JobDraft,
  mode: ChatMode,
  where: { hostId: string; folder: string },
  itemKey: string,
): JobDraft => followPlace(draft, chatModeChange(draft, mode, where, itemKey));

function chatModeChange(
  draft: JobDraft,
  mode: ChatMode,
  where: { hostId: string; folder: string },
  itemKey: string,
): JobDraft {
  const { action } = draft;
  if (action.type === 'script') return draft;
  const { prompt, skill, includePayload } = action;
  const text = { prompt, skill, includePayload };
  if (mode === 'existing') {
    return { ...draft, action: setActionFields({ type: 'message', chatId: '' }, text) };
  }
  const from = action.type === 'message' ? { ...where, ...text } : action;
  const type = mode === 'spawn' ? 'spawn' : 'continue';
  return {
    ...draft,
    action: setActionFields({ ...from, type } as JobAction, {
      key: mode === 'item' ? itemKey : undefined,
      ...(type === 'spawn' ? { shareKey: undefined } : {}),
    }),
  };
}

/** Chat or script, the first choice under "What". */
export const withActionKind = (
  draft: JobDraft,
  kind: 'chat' | 'script',
  where: { hostId: string; folder: string },
): JobDraft => followPlace(draft, actionKindChange(draft, kind, where));

function actionKindChange(
  draft: JobDraft,
  kind: 'chat' | 'script',
  where: { hostId: string; folder: string },
): JobDraft {
  const { action } = draft;
  if (kind === 'script') {
    if (action.type === 'script') return draft;
    const placed =
      action.type === 'message' ? where : { hostId: action.hostId, folder: action.folder };
    return { ...draft, action: { type: 'script', ...placed, command: '' } };
  }
  if (action.type !== 'script') return draft;
  return {
    ...draft,
    action: { type: 'spawn', hostId: action.hostId, folder: action.folder, prompt: '' },
  };
}

/** A model the chosen permission mode cannot run under drops that mode, rather than failing at fire time. */
export function withModel(draft: JobDraft, model: string): JobDraft {
  const { action } = draft;
  if (action.type !== 'spawn' && action.type !== 'continue') return draft;
  const { permissionMode } = action;
  const unsupported =
    model !== '' &&
    permissionMode !== undefined &&
    !permissionModesFor(model).includes(permissionMode);
  return withAction(draft, {
    model: model || undefined,
    ...(unsupported ? { permissionMode: undefined } : {}),
  });
}
