import type { ChatPlatform, PersistedTranscript } from '../src/chat/persistence.js';
import type { ChatRow } from '../src/chat/row.js';
import type { WireEvent } from '@patch/wire';
import { configureClient, type PlatformAdapter } from '../src/platform.js';

const values = new Map<string, string>();

export const memory = {
  clear: (): void => values.clear(),
  has: (key: string): boolean => values.has(key),
  get: (key: string): string | undefined => values.get(key),
  set: (key: string, value: string): void => void values.set(key, value),
};

/** What the test surface has drawn and kept: `shown` null means every chat is on screen. */
export const device = {
  shown: null as Set<string> | null,
  list: null as readonly ChatRow[] | null,
  transcripts: new Map<string, PersistedTranscript>(),
  republished: [] as string[],
  reset(): void {
    device.shown = null;
    device.list = null;
    device.transcripts.clear();
    device.republished = [];
  },
};

export const chats: ChatPlatform = {
  persistence: {
    loadList: () => device.list,
    saveList: (rows) => void (device.list = rows()),
    loadTranscript: async (chatId) => device.transcripts.get(chatId) ?? null,
    saveEvents(chatId, events, span) {
      const held = device.transcripts.get(chatId);
      const events_ = [...(held?.events ?? []), ...events].filter((e) => {
        const seq = (e as { seq?: number }).seq;
        return seq !== undefined && seq >= span.first && seq <= span.last;
      });
      device.transcripts.set(chatId, {
        events: events_,
        span,
        branchId: held?.branchId ?? null,
        resolutions: held?.resolutions ?? [],
      });
    },
    saveResolution(chatId, requestId, decision, answers) {
      const held = device.transcripts.get(chatId);
      if (!held) return;
      const step = { decision, ...(answers ? { answers } : {}) };
      const hit = held.resolutions.find((r) => r.requestId === requestId);
      if (hit) hit.steps.push(step);
      else held.resolutions.push({ requestId, steps: [step] });
    },
    setBranch(chatId, branchId) {
      const held = device.transcripts.get(chatId);
      if (held) held.branchId = branchId;
    },
    dropTranscript: (chatId) => void device.transcripts.delete(chatId),
    pruneTranscripts(keep) {
      for (const id of [...device.transcripts.keys()])
        if (!keep.has(id)) device.transcripts.delete(id);
    },
  },
  isShown: (chatId) => device.shown === null || device.shown.has(chatId),
  artifactRepublished: (url) => void device.republished.push(url),
};

/** What the test surface has sent on its connection; `down` makes sending throw, as with no link. */
export const wire = {
  sent: [] as WireEvent[],
  released: [] as string[],
  down: false,
  reset(): void {
    wire.sent = [];
    wire.released = [];
    wire.down = false;
  },
};

/** The toasts the test surface has drawn. */
export const toasts = {
  errors: [] as Array<{ title: unknown; opts?: { detail?: string | Error; retry?: () => void } }>,
  oks: [] as string[],
  reset(): void {
    toasts.errors = [];
    toasts.oks = [];
  },
};

export const platformBase: PlatformAdapter = {
  storage: {
    getString: (key) => values.get(key),
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
    keys: (prefix) => [...values.keys()].filter((k) => k.startsWith(prefix)),
  },
  delivery: {
    send: (event) => {
      if (wire.down) throw new Error('not connected to the server');
      wire.sent.push(event);
    },
    outbox: {
      release: (entry) => void wire.released.push(entry.localId),
      upload: async (_entry, file) => ({
        id: file.key,
        name: file.name,
        mimeType: file.mimeType,
        kind: file.kind,
      }),
      promote: async () => ({}),
      localAttachments: (entry) =>
        entry.files.map((f) => ({ name: f.name, kind: f.kind, uri: f.source ?? '' })),
    },
  },
  toast: {
    error: (title, opts) => void toasts.errors.push({ title, ...(opts ? { opts } : {}) }),
    ok: (message) => void toasts.oks.push(message),
  },
  serverUrl: (path) => `https://patch.test${path}`,
  chats,
};

configureClient(platformBase);
