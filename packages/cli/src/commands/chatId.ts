// spec/17 § Commands — "`<id>` accepts the full ULID or a unique prefix".
//
// The host and server routes take exact ids only, so a prefix (or a name) is resolved
// here, against the same chat list `patch chats list` reads on this transport
// (archived included — `get`/`archive --archived false` on an archived chat
// must still find it). Anything that is not a partial ULID (a full id, or a
// special thread's `thread_manager`-style id) is passed through untouched.

import type { Transport } from '../transport/index.js';
import { findInChats, requireCallerChat, type ChatSummary } from './_common.js';

const ULID_LENGTH = 26;
const ULID_PREFIX = /^[0-9A-HJKMNP-TV-Z]+$/;
// Chats created before ULID ids (and imported ones) carry a lowercase UUID id.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_PREFIX = /^[0-9a-f]{1,8}(-[0-9a-f]{0,4}){0,3}(-[0-9a-f]{0,12})?$/;
const SPECIAL_THREAD = /^thread_[a-z]+$/;
// A job's chat (`jobchat-j_<job>[-<item>]`) has a fixed, non-ULID id that is
// not in the chat list, so it is always passed through as given.
const JOB_CHAT = /^jobchat-/;

/**
 * Resolves against every host's chats: no caller ever names a host. Over the
 * host socket that is the account-wide `/internal/chats`, which the CLI
 * only asks from inside a chat; over REST the listing is account-wide
 * already. `id` is a full id, a unique id prefix, or a chat's exact name.
 */
export async function resolveChatId(t: Transport, id: string): Promise<string> {
  if (SPECIAL_THREAD.test(id) || JOB_CHAT.test(id)) return id;
  if (id.length >= ULID_LENGTH && ULID_PREFIX.test(id.toUpperCase())) return id;
  if (UUID.test(id.toLowerCase())) return id.toLowerCase();
  if (t.kind === 'uds') requireCallerChat('finding a chat');
  const found = await findInChats(t, (chats) => matchChat(chats, id));
  if (found !== undefined) return found;
  throw new Error(`no chat on this account has an id starting ${id} or is named ${id}`);
}

/** The id of the one chat `id` starts or names; an error when it fits several. */
function matchChat(chats: ChatSummary[], id: string): string | undefined {
  const upper = id.toUpperCase();
  const lowerId = id.toLowerCase();
  const byId = chats.filter(
    (c) =>
      (ULID_PREFIX.test(upper) && c.chatId.startsWith(upper)) ||
      (UUID_PREFIX.test(lowerId) && c.chatId.startsWith(lowerId)),
  );
  if (byId.length === 1) return byId[0]!.chatId;
  if (byId.length > 1) {
    throw new Error(
      `${id} is ambiguous: it starts ${byId.length} chats (${byId.map((c) => c.chatId).join(', ')})`,
    );
  }
  const lower = id.toLowerCase();
  const byName = chats.filter((c) => c.name?.toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!.chatId;
  if (byName.length > 1) {
    throw new Error(
      `${id} is ambiguous: ${byName.length} chats have that name (${byName.map((c) => c.chatId).join(', ')})`,
    );
  }
  return undefined;
}
