import type { PadView } from '@patch/wire';
import { request } from '../request.js';

export interface ViewJson {
  id: string;
  chatId: string;
  title: string;
  template: 'review-list';
  rev: number;
  data: { heading?: string; items: { id: string; title: string; detail?: string }[] };
  marks: Record<string, ViewMark>;
  unsent: number;
  createdAt: number;
  updatedAt: number;
}

export interface ViewUnchanged {
  rev: number;
  unchanged: true;
  unsent: number;
}

export interface PadLibraryScreen {
  padId: string;
  screenId: string;
  name: string;
  thumbUrl: string | null;
  device: 'desktop' | 'phone';
}

export interface PadLibrary {
  apps: { app: string; screens: PadLibraryScreen[] }[];
}

export interface PadCreateBody {
  name: string;
  app?: string;
  device: 'desktop' | 'phone';
  chatId: string;
  /** Screens captured from the live app: each one self-contained HTML. */
  screens?: { name: string; html: string; width?: number }[];
  /** Screens of earlier Pads to start from. */
  from?: { padId: string; screenId: string }[];
}

/** A lasting view (spec/14 § Views). */
export interface ViewMark {
  verdict: 'yes' | 'no' | null;
  note: string;
  unsent: boolean;
  at: number;
}

/** A pad id: the name's words, then characters of its own so two pads of one name do not meet. */
function newPadId(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${words || 'pad'}-${Math.random().toString(36).slice(2, 8)}`;
}

export const padsApi = {
  /** File the screen on show for one chat's agent to read: a screenshot (`png`, base64) or the page as one HTML file. */
  captureScreen: (body: {
    surface: 'web' | 'phone';
    chatId: string;
    route: string;
    viewport: { width: number; height: number };
    png?: string;
    html?: string;
    css?: string;
  }) => request<{ id: string }>('/api/captures', { method: 'POST', body }),
  listPads: () => request<{ pads: PadView[] }>('/api/pads'),
  padLibrary: () => request<PadLibrary>('/api/pads/library'),
  getView: (id: string) => request<ViewJson>(`/api/views/${encodeURIComponent(id)}`),
  pollView: (id: string, since: number) =>
    request<ViewJson | ViewUnchanged>(`/api/views/${encodeURIComponent(id)}?since=${since}`),
  markView: (
    id: string,
    body: { itemId: string; verdict?: 'yes' | 'no' | null; note?: string },
    signal?: AbortSignal,
  ) =>
    request<ViewJson>(`/api/views/${encodeURIComponent(id)}/marks`, {
      method: 'POST',
      repeatable: true,
      body,
      signal,
    }),
  sendView: (id: string, signal?: AbortSignal) =>
    request<{ sent: number; view: ViewJson }>(`/api/views/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      repeatable: true,
      signal,
    }),
  deleteView: (id: string) =>
    request<{ ok: true }>(`/api/views/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getPad: (id: string) => request<PadView>(`/api/pads/${encodeURIComponent(id)}`),
  /** The pad is made under an id chosen here, so the request sent again after a drop is the one pad. */
  createPad: (body: PadCreateBody, id = newPadId(body.name)) =>
    request<PadView>('/api/pads', {
      method: 'POST',
      body: { id, ...body },
      repeatable: true,
    }),
  addPadScreens: (id: string, screens: { name: string; html: string; width?: number }[]) =>
    request<PadView>(`/api/pads/${encodeURIComponent(id)}/screens`, {
      method: 'POST',
      body: { screens },
    }),
  patchPad: (
    id: string,
    body: {
      name?: string;
      device?: 'desktop' | 'phone';
      share?: 'private' | 'link' | 'public';
      rotate?: boolean;
    },
    signal?: AbortSignal,
  ) => request<PadView>(`/api/pads/${encodeURIComponent(id)}`, { method: 'PATCH', body, signal }),
  /** Send a Pad's pending changes and what was typed with them into its chat as the batch `batch`. */
  sendPad: (id: string, batch: string, message?: string) =>
    request<unknown>(`/api/pads/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      repeatable: true,
      body: { id: batch, message },
    }),
  deletePad: (id: string) =>
    request<null>(`/api/pads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
