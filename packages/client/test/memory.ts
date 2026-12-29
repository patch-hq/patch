import type { ChatPlatform, PersistedTranscript } from '../src/chat/persistence.js';
import type { ChatRow } from '../src/chat/row.js';
import type { WireEvent } from '@patch/wire';
import { NOT_CONNECTED_MESSAGE } from '../src/connection/connection.js';
import { createAttachmentStore, type AttachmentFiles } from '../src/drafts/attachmentStore.js';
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
    saveResolution(chatId, requestId, decision, answers, ended) {
      const held = device.transcripts.get(chatId);
      if (!held) return;
      const step = { decision, ...(answers ? { answers } : {}), ...(ended ? { ended } : {}) };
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
  /** Makes the next uploads fail with this. */
  uploadError: null as Error | null,
  reset(): void {
    wire.sent = [];
    wire.released = [];
    wire.down = false;
    wire.uploadError = null;
  },
};

export interface TestFile {
  name: string;
  mimeType: string;
}

/** What the test surface does with draft files: every call is answered at once, and a test replaces one to hold or fail it. */
export const draftFiles = {
  released: [] as string[],
  upload: (async (_target, file) => ({
    ref: {
      id: `srv-${file.name}`,
      name: file.name,
      kind: 'file',
      mimeType: file.mimeType,
      url: `/u/${file.name}`,
    },
  })) as AttachmentFiles<TestFile>['upload'],
  remove: (async () => undefined) as AttachmentFiles<TestFile>['remove'],
  detach: (async () => undefined) as AttachmentFiles<TestFile>['detach'],
  reset(): void {
    draftFiles.released = [];
    draftFiles.upload = (async (_target, file) => ({
      ref: {
        id: `srv-${file.name}`,
        name: file.name,
        kind: 'file',
        mimeType: file.mimeType,
        url: `/u/${file.name}`,
      },
    })) as AttachmentFiles<TestFile>['upload'];
    draftFiles.remove = async () => undefined;
    draftFiles.detach = async () => undefined;
  },
};

export const attachments = createAttachmentStore<TestFile>({
  describe: (file) => ({
    ...file,
    ...(file.mimeType.startsWith('image/') ? { preview: `blob:${file.name}` } : {}),
  }),
  releasePreview: (url) => void draftFiles.released.push(url),
  upload: (target, file, key, signal) => draftFiles.upload(target, file, key, signal),
  remove: (target, id) => draftFiles.remove(target, id),
  detach: (chatId, ids) => draftFiles.detach(chatId, ids),
});

/** The new-chat drafts a dictation is speaking into. */
export const dictating = new Set<string>();

/** The toasts the test surface has drawn. */
export const toasts = {
  errors: [] as Array<{
    title: unknown;
    opts?: {
      detail?: string | Error;
      retry?: () => void;
      action?: { label: string; run: () => void };
    };
  }>,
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
      if (wire.down) throw new Error(NOT_CONNECTED_MESSAGE);
      wire.sent.push(event);
    },
    outbox: {
      release: (entry) => void wire.released.push(entry.localId),
      upload: async (_entry, file) => {
        if (wire.uploadError) throw wire.uploadError;
        return {
          id: file.key,
          name: file.name,
          mimeType: file.mimeType,
          kind: file.kind,
        };
      },
      promote: async () => ({}),
      localAttachments: (entry) =>
        entry.files.map((f) => ({ name: f.name, kind: f.kind, uri: f.source ?? '' })),
    },
  },
  drafts: {
    attachments: attachments.useComposerAttachmentStore,
    holds: (id) => dictating.has(id),
    newChatRoute: (id) => `/new?draft=${id}`,
  },
  toast: {
    error: (title, opts) => void toasts.errors.push({ title, ...(opts ? { opts } : {}) }),
    ok: (message) => void toasts.oks.push(message),
  },
  serverUrl: (path) => `https://patch.test${path}`,
  credential: {
    load: () => null,
    renew: async () => ({ kind: 'renewed' }),
    ensureDeviceKey: async () => true,
    sign: () => null,
    refused: () => undefined,
  },
  rest: {
    surfaceKind: 'web',
    async multipart(fields, parts) {
      const form = new FormData();
      for (const [name, value] of Object.entries(fields)) form.append(name, value);
      for (const part of parts) form.append(part.field, part.source as Blob, part.name);
      return { body: form, headers: {} };
    },
    streamFetch: (input, init) => fetch(input, init),
    reportsUploads: () => true,
  },
  chats,
};

configureClient(platformBase);
