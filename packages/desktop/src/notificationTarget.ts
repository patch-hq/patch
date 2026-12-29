// Where a clicked toast lands (spec/09 § Batch check-in, § Account sign-in).
// `batch` and `sign-in` notifications carry a reserved non-chat `chatId`, so
// they must never be resolved as a chat.

export function notificationClickPath(
  kind: string | undefined,
  chatId: string | undefined,
  hostId?: string,
  cardId?: string,
): string | null {
  if (kind === 'batch') return '/batch';
  if (kind === 'host-health')
    return hostId ? `/settings/hosts?host=${encodeURIComponent(hostId)}` : '/settings/hosts';
  if (kind === 'signin-request') return null;
  if (kind === 'sign-in') return '/settings/providers';
  if (!chatId) return null;
  const chat = `/chats/${encodeURIComponent(chatId)}`;
  return cardId ? `${chat}?card=${encodeURIComponent(cardId)}` : chat;
}
