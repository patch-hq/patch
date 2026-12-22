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

export const padsApi = {
  /** File the screen on show for agents to read: a screenshot (`png`, base64) or the page as one HTML file. */
  captureScreen: (body: {
    surface: 'web' | 'phone';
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
      body,
      signal,
    }),
  sendView: (id: string, signal?: AbortSignal) =>
    request<{ sent: number; view: ViewJson }>(`/api/views/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      signal,
    }),
  deleteView: (id: string) =>
    request<{ ok: true }>(`/api/views/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getPad: (id: string) => request<PadView>(`/api/pads/${encodeURIComponent(id)}`),
  createPad: (body: PadCreateBody) => request<PadView>('/api/pads', { method: 'POST', body }),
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
  /** Send a Pad's pending changes into its chat as the batch `batch`. */
  sendPad: (id: string, batch: string) =>
    request<unknown>(`/api/pads/${encodeURIComponent(id)}/send`, {
      method: 'POST',
      body: { id: batch },
    }),
  deletePad: (id: string) =>
    request<null>(`/api/pads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
