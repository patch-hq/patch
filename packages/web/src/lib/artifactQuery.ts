import { api } from '../api/rest.js';

/** Where an artifact is served and what it is called; the pane and its tab share the answer. */
export const artifactQuery = (chatId: string, artifactId: string) => ({
  queryKey: ['artifact', chatId, artifactId],
  queryFn: () => api.getChatArtifact(chatId, artifactId),
});
