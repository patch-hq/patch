import { request } from '../request.js';

/** An artifact in the account's library (spec/14 § Artifacts — The library). */
export interface LibraryArtifact {
  chatId: string;
  chatName: string | null;
  artifactId: string;
  title: string;
  path: string;
  updatedAt: number;
  /** The template it was made from. */
  templateId?: string;
  url: string;
  thumbUrl: string;
}

export interface ArtifactTemplate {
  templateId: string;
  name: string;
  /** The chat it was kept from, and where that chat works. */
  chatId: string;
  hostId: string;
  folder: string;
  createdAt: number;
  updatedAt: number;
  /** How many artifacts were made from it. */
  used: number;
  url: string;
  thumbUrl: string;
}

export const artifactsApi = {
  /** Every chat's artifacts, newest first: the first `limit` of `total`. */
  listArtifacts: (ask: { q?: string; templateId?: string; limit?: number } = {}) => {
    const query = Object.entries(ask)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    return request<{ total: number; artifacts: LibraryArtifact[] }>(
      `/api/artifacts${query ? `?${query}` : ''}`,
    );
  },
  listArtifactTemplates: () =>
    request<{ templates: ArtifactTemplate[] }>('/api/artifact-templates'),
  /** Keep an artifact as it is now as a template. */
  saveArtifactTemplate: (chatId: string, artifactId: string) =>
    request<{ templateId: string; name: string }>('/api/artifact-templates', {
      method: 'POST',
      body: { chatId, artifactId },
    }),
  deleteArtifactTemplate: (templateId: string) =>
    request<{ ok: true }>(`/api/artifact-templates/${encodeURIComponent(templateId)}`, {
      method: 'DELETE',
    }),
};
