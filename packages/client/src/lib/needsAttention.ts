import { deriveBadge } from '@patch/wire';
import type { ChatRow } from '../chat/row.js';

/**
 * "Needs attention" (todo: "Add a mode showing just what needs attention and no
 * other chats — i.e. chats that have finished."). A chat needs attention when
 * its badge is `done` (the agent finished and produced new output you haven't
 * seen) or `permission` (the agent paused on a yes/no). A `working` chat is
 * still going — not yet finished — and a `read` chat has already been seen, so
 * neither needs attention.
 */
export function needsAttention(row: ChatRow): boolean {
  const badge = deriveBadge(row);
  // A thread the agent left on a QUESTION is paused on the user and needs an
  // answer to move — it needs attention even once seen (patch/todo.md § Features
  // to add — "Current status": distinguish a question from a merely-stopped
  // thread). A `complete` thread is just stopped and can be picked up any time,
  // so it only surfaces via the normal done/permission badges.
  // `errored` is here for a reason that would otherwise bite silently: adding
  // the errored badge took failed chats OUT of `done`, and without this line
  // they would have dropped out of the attention queue altogether — the exact
  // opposite of the point. A chat whose work did not happen is the strongest
  // possible claim on attention.
  // `background` and `monitoring` are deliberately NOT here, for the same
  // reason `working` is not: a chat with a background command still running,
  // or a self-wake armed, has not finished, so it is not yet a result to look
  // at. It rejoins the queue as `done` the moment it has something new to show.
  // A `report` is the agent electing to say this chat is worth the user's
  // attention (spec/04 § Current status) — the only sidebar state it chooses
  // for itself. Leaving it out would mean the one thing an overnight job did
  // deliberately to be noticed was the one thing the attention filter hid.
  return (
    badge === 'done' ||
    badge === 'permission' ||
    badge === 'errored' ||
    badge === 'signin' ||
    row.statusKind === 'report'
  );
}
