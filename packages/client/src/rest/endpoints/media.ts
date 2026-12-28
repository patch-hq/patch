import { request } from '../request.js';

export const mediaApi = {
  /** Read links for files an element loads without a header (spec/01 § Links). */
  mediaLinks: (paths: string[]) =>
    request<{ links: Record<string, string>; expiresAt: number }>('/api/media/links', {
      method: 'POST',
      repeatable: true,
      body: { paths },
    }),
  /** A link to an artifact's page that may also save its state (spec/14 § Artifacts). */
  viewArtifact: (chatId: string, artifactId: string) =>
    request<{ url: string }>(
      `/api/chats/${encodeURIComponent(chatId)}/artifact/${encodeURIComponent(artifactId)}/view`,
      { method: 'POST', repeatable: true },
    ),
  /** An action the user has just sent from an artifact's page; `id` makes a second send of it nothing. */
  actOnArtifact: (
    chatId: string,
    artifactId: string,
    action: { id: string; at: string; text: string },
  ) =>
    request<null>(
      `/api/chats/${encodeURIComponent(chatId)}/artifact/${encodeURIComponent(artifactId)}/action`,
      { method: 'POST', repeatable: true, body: action },
    ),
};
