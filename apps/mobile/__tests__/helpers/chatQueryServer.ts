// A stand-in for POST /api/chats/query over a fixed list of chats: pages by an
// index cursor, reports the whole total, and does no filtering of its own (a test
// asserts the query it was asked, not the server's answer to it).

export function wireChat(chatId: string, over: object = {}): Record<string, unknown> {
  return {
    chatId,
    name: `Chat ${chatId}`,
    hostId: 'd1',
    folder: '/jobs',
    chatStatus: { state: 'idle', since: 0 },
    permissionMode: 'default',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 5,
    pendingWake: null,
    snoozedUntil: null,
    ...over,
  };
}

export function serveQuery(
  all: () => Record<string, unknown>[],
): (req: { limit: number; cursor?: string }) => Promise<unknown> {
  return ({ limit, cursor }) => {
    const chats = all();
    const start = cursor === undefined ? 0 : Number(cursor);
    const page = chats.slice(start, start + limit);
    const end = start + page.length;
    return Promise.resolve({
      chats: page,
      total: chats.length,
      nextCursor: end < chats.length ? String(end) : null,
    });
  };
}
