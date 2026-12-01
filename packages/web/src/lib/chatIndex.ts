// The chat index: GET /api/chats, put into the chat store (spec/05 § Loading).
// One loader for every surface that shows the chat list: the app shell on a cold
// start, and the display page.

import { api } from '../api/rest.js';
import { useChatStore } from '../stores/chatStore.js';

export async function loadChatIndex(): Promise<Awaited<ReturnType<typeof api.listChats>>> {
  const r = await api.listChats();
  useChatStore.getState().hydrate(
    r.chats.map((c) => ({
      chatId: c.chatId,
      name: c.name,
      hostId: c.hostId,
      permissionMode: c.permissionMode,
      // G2-d4: the daemon-captured first-message snippet — lets the sidebar
      // label unnamed/archived rows distinctly even when several share a
      // folder basename.
      preview: c.preview,
      // patch/todo.md — `/goal`: the chat's goal, shown at the top of the
      // chat. Carried on cold-start so it's visible before the live WS.
      goal: c.goal,
      // patch/todo.md — Reminders: the chat's reminder, shown at the top of
      // the chat. Carried on cold-start so it's visible before the live WS.
      reminder: c.reminder,
      // spec/02 § Self-wake: the chat's pending wake, so the wake bar (with
      // its countdown) is up on cold-start rather than only after the next
      // live chat.state.
      pendingWake: c.pendingWake,
      folder: c.folder,
      status: c.status,
      pinned: c.pinned,
      pinnedAt: c.pinnedAt,
      disabled: c.disabled,
      lastUpdated: c.lastUpdated,
      lastUserActivity: c.lastUserActivity,
      jobId: c.jobId,
      // spec/02 § Background task completions — a chat can cold-start idle
      // with a background command still running, and the next live
      // `chat.state` only comes when something changes. `null` here is the
      // server saying it does not know, and stays unknown.
      backgroundTasks: c.backgroundTasks,
      runningAgents: c.runningAgents,
      // spec/05 § Chat status: the server's status, so a cold start draws
      // the same badge the live stream does.
      ...(c.chatStatus ? { chatStatus: c.chatStatus } : {}),
      // spec/04 § Hidden. Nothing in this snapshot is hidden, and saying so
      // clears a stale `true` on a chat that was shown from another surface.
      hidden: c.hidden,
    })),
  );
  return r;
}
