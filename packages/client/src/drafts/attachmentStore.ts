// The attachments of unsent drafts. A file attached to a draft uploads at once and is registered on the
// server-held draft, so every open surface shows the same chip. Keyed by draft key: an existing chat's id, or
// a new-chat draft's own id. The server owns what a draft holds; this is the local projection of it, one entry
// per attachment, each uploading, uploaded or failed. A failed upload keeps its chip and its file for Retry.
// What a file is on this surface, and how it is uploaded, is the surface's `AttachmentFiles`.

import { createAccountStore } from '../stores/accountStore.js';
import { errorCopy, type AttachmentKind, type DraftAttachmentRef } from '@patch/wire';
import { platform } from '../platform.js';

/** Where a draft key's attachments upload to and are served from: a new-chat draft has no chat until its first send. */
export type AttachmentTarget =
  | { kind: 'chat'; chatId: string }
  | { kind: 'new-chat-draft'; draftId: string };

export interface DraftAttachment<F> {
  /** The server id once uploaded; a local temp id while uploading. */
  key: string;
  name: string;
  kind: AttachmentKind;
  /** Empty when the surface could not tell. */
  mimeType: string;
  /** Where the chip's image or link points, once uploaded. */
  url?: string;
  /** The thumbnail of a file this surface attached; kept after the upload so the chip does not flash. */
  previewUrl?: string;
  /** The file this surface attached, kept for Retry and markup. Absent on a chip another surface added. */
  file?: F;
  status: 'uploading' | 'uploaded' | 'failed';
}

/** What a surface knows of its files and the server's attachment routes. */
export interface AttachmentFiles<F> {
  describe(file: F): { name: string; mimeType: string; preview?: string };
  /** A preview `describe` made is no longer shown. */
  releasePreview(url: string): void;
  /**
   * `key` is the file's own: sent again under it, after an answer was lost, it is the same attachment.
   * `signal` ends a wait for the link or the host: nothing wants the file any more.
   */
  upload(
    target: AttachmentTarget,
    file: F,
    key: string,
    signal: AbortSignal,
  ): Promise<{ ref: DraftAttachmentRef }>;
  remove(target: AttachmentTarget, id: string): Promise<unknown>;
  /** Take the files off the draft of `chatId` without deleting them: a send now owns them. */
  detach(chatId: string, ids: string[]): Promise<unknown>;
}

/** The part of a surface's attachment store that does not depend on its file type. */
export interface AttachmentRegistry {
  getState(): {
    byKey: Record<string, { key: string }[]>;
    discardAll(draftKey: string, target: AttachmentTarget): void;
    applyList(
      entries: { draftKey: string; attachments: DraftAttachmentRef[] }[],
      kind: AttachmentTarget['kind'],
    ): void;
    applyAttachmentsChanged(draftKey: string, attachments: DraftAttachmentRef[]): void;
  };
}

/** A stable empty list, so a selector for a key with nothing never re-renders. */
export const NO_ATTACHMENTS: never[] = [];

export const attachmentKindForMime = (mime: string): AttachmentKind =>
  mime.toLowerCase().startsWith('image/') ? 'image' : 'file';

/** A drawing has no pixel size of its own, and a phone's native image view cannot draw one. */
export const isSvg = (name: string): boolean => /\.svg$/i.test(name);

let seq = 0;
const tempKey = (): string =>
  `local-${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 8)}`;

export interface AttachmentState<F> {
  byKey: Record<string, DraftAttachment<F>[]>;
  /** Attach `files` to `draftKey`, uploading each at once. */
  attach(draftKey: string, target: AttachmentTarget, files: F[]): void;
  retry(draftKey: string, target: AttachmentTarget, key: string): void;
  /** Remove a chip, deleting it on the server if it uploaded. */
  remove(draftKey: string, target: AttachmentTarget, key: string): void;
  /** Swap a chip's file in place (markup): another file, so another key. */
  replaceFile(draftKey: string, target: AttachmentTarget, key: string, file: F): void;
  /** Drop every entry without deleting server-side bytes: a send took them, and the files now belong to its message. */
  detachAll(draftKey: string): DraftAttachment<F>[];
  /** As `detachAll`, for the entries in `keys`; anything attached since stays. */
  detach(draftKey: string, keys: string[]): DraftAttachment<F>[];
  /** Drop every entry and delete each on the server: nothing is kept. */
  discardAll(draftKey: string, target: AttachmentTarget): void;
  /** The account's attachments for every draft of one kind, as sent after auth.ok. */
  applyList(
    entries: { draftKey: string; attachments: DraftAttachmentRef[] }[],
    kind: AttachmentTarget['kind'],
  ): void;
  /** `draftKey`'s attachments changed, on any surface, this one's echo included. */
  applyAttachmentsChanged(draftKey: string, attachments: DraftAttachmentRef[]): void;
  _reset(): void;
}

export function createAttachmentStore<F>(files: AttachmentFiles<F>) {
  type Entry = DraftAttachment<F>;
  const fail = (err: unknown, what: Parameters<typeof errorCopy.failed>[0]) =>
    platform().toast.error(errorCopy.failed(what), { detail: err as Error });

  /** `draftKey::key` of files sent while still uploading. */
  const sentWhileUploading = new Set<string>();
  /** `draftKey::localKey` to the server id the file took on landing, so a key held from before the upload finished still names it. */
  const landedAs = new Map<string, string>();
  /** Which kind of draft each key belongs to, so a snapshot of one kind never touches the other's. */
  const keyKinds = new Map<string, AttachmentTarget['kind']>();
  /** Uploads in flight, by `draftKey::key` as the upload started. Each resolves, never rejects, to the settled entry. */
  const uploading = new Map<string, { done: Promise<Entry>; wait: AbortController }>();
  /** The settled entry of each upload that finished, kept until the draft lets go of the chip: a Send holding a stale `uploading` snapshot can still ask. */
  const settled = new Map<string, Entry>();

  /** Nothing wants the file of `key` any more: an upload still waiting to go does not go. */
  const endAttachmentUpload = (draftKey: string, key: string): void =>
    uploading.get(`${draftKey}::${key}`)?.wait.abort();

  const release = (e: Entry): void => {
    if (e.previewUrl) files.releasePreview(e.previewUrl);
  };

  const store = createAccountStore<AttachmentState<F>>((set, get) => {
    const edit = (draftKey: string, change: (list: Entry[]) => Entry[]): void =>
      set((s) => {
        const byKey = { ...s.byKey };
        const next = change(byKey[draftKey] ?? []);
        if (next.length === 0) delete byKey[draftKey];
        else byKey[draftKey] = next;
        return { byKey };
      });

    const start = (draftKey: string, target: AttachmentTarget, entry: Entry, file: F): void => {
      const key = entry.key;
      settled.delete(`${draftKey}::${key}`);
      const wait = new AbortController();
      const upload = { done: runUpload(draftKey, target, entry, file, wait.signal), wait };
      uploading.set(`${draftKey}::${key}`, upload);
      void upload.done.then((done) => {
        if (uploading.get(`${draftKey}::${key}`) !== upload) return;
        settled.set(`${draftKey}::${key}`, done);
        uploading.delete(`${draftKey}::${key}`);
      });
    };

    async function runUpload(
      draftKey: string,
      target: AttachmentTarget,
      entry: Entry,
      file: F,
      signal: AbortSignal,
    ): Promise<Entry> {
      const key = entry.key;
      try {
        const { ref } = await files.upload(target, file, key, signal);
        const done: Entry = {
          ...entry,
          key: ref.id,
          name: ref.name,
          kind: ref.kind,
          mimeType: ref.mimeType,
          url: ref.url,
          status: 'uploaded',
        };
        landedAs.set(`${draftKey}::${key}`, ref.id);
        if (!get().byKey[draftKey]?.some((a) => a.key === key)) {
          // Left the draft while it uploaded. Sent: the message owns it, so only an existing chat's draft listing goes
          // (a new-chat draft is promoted whole). Removed or replaced: nothing wants it.
          const wasSent = sentWhileUploading.delete(`${draftKey}::${key}`);
          const settle =
            wasSent && target.kind === 'new-chat-draft'
              ? Promise.resolve()
              : wasSent && target.kind === 'chat'
                ? files.detach(target.chatId, [ref.id])
                : files.remove(target, ref.id);
          settle.catch((err: Error) => console.error('draft attachment release:', err.message));
          return done;
        }
        // The server's broadcast can beat the HTTP response: it was then added as a remote chip under `ref.id`, and this entry replaces it.
        edit(draftKey, (list) =>
          list
            .filter((a) => a.key === key || a.key !== ref.id)
            .map((a) => (a.key === key ? done : a)),
        );
        return done;
      } catch (err) {
        const failed: Entry = {
          ...entry,
          status: 'failed',
        };
        if (signal.aborted) {
          sentWhileUploading.delete(`${draftKey}::${key}`);
          return failed;
        }
        edit(draftKey, (list) => list.map((a) => (a.key === key ? failed : a)));
        fail(err, 'upload');
        return failed;
      }
    }

    return {
      byKey: {},

      attach(draftKey, target, picked) {
        if (picked.length === 0) return;
        keyKinds.set(draftKey, target.kind);
        const entries = picked.map((file): [Entry, F] => {
          const { name, mimeType, preview } = files.describe(file);
          const kind = attachmentKindForMime(mimeType);
          return [
            {
              key: tempKey(),
              name: name || kind,
              kind,
              mimeType,
              file,
              ...(preview ? { previewUrl: preview } : {}),
              status: 'uploading',
            },
            file,
          ];
        });
        edit(draftKey, (list) => [...list, ...entries.map(([e]) => e)]);
        for (const [e, file] of entries) start(draftKey, target, e, file);
      },

      retry(draftKey, target, key) {
        const held = get().byKey[draftKey]?.find((a) => a.key === key);
        if (held?.file === undefined) return;
        const entry: Entry = { ...held, status: 'uploading' };
        edit(draftKey, (list) => list.map((a) => (a.key === key ? entry : a)));
        start(draftKey, target, entry, held.file);
      },

      remove(draftKey, target, key) {
        const entry = get().byKey[draftKey]?.find((a) => a.key === key);
        edit(draftKey, (list) => list.filter((a) => a.key !== key));
        if (!entry) return;
        endAttachmentUpload(draftKey, key);
        release(entry);
        if (entry.status === 'uploaded')
          files.remove(target, key).catch((err) => fail(err, 'remove'));
      },

      replaceFile(draftKey, target, key, file) {
        const held = get().byKey[draftKey]?.find((a) => a.key === key);
        if (!held) return fail(new Error('the attachment was removed meanwhile'), 'annotate');
        endAttachmentUpload(draftKey, key);
        release(held);
        const { name, mimeType, preview } = files.describe(file);
        const { previewUrl: _old, ...rest } = held;
        const entry: Entry = {
          ...rest,
          key: tempKey(),
          file,
          name,
          mimeType,
          ...(preview ? { previewUrl: preview } : {}),
          status: 'uploading',
        };
        edit(draftKey, (list) => list.map((a) => (a.key === key ? entry : a)));
        // The new upload supersedes the old server copy; a chip still uploading has none yet.
        if (held.status === 'uploaded')
          files.remove(target, key).catch((err) => fail(err, 'remove'));
        start(draftKey, target, entry, file);
      },

      detach(draftKey, keys) {
        const sent = new Set(keys.map((k) => landedAs.get(`${draftKey}::${k}`) ?? k));
        const removed = (get().byKey[draftKey] ?? []).filter((a) => sent.has(a.key));
        for (const a of removed)
          if (a.status === 'uploading') sentWhileUploading.add(`${draftKey}::${a.key}`);
        for (const k of keys) settled.delete(`${draftKey}::${k}`);
        // Previews are not released: they now belong to the message.
        edit(draftKey, (list) => list.filter((a) => !sent.has(a.key)));
        return removed;
      },

      detachAll(draftKey) {
        return get().detach(
          draftKey,
          (get().byKey[draftKey] ?? []).map((a) => a.key),
        );
      },

      discardAll(draftKey, target) {
        const removed = get().byKey[draftKey] ?? [];
        edit(draftKey, () => []);
        for (const a of removed) {
          endAttachmentUpload(draftKey, a.key);
          release(a);
          if (a.status === 'uploaded')
            files.remove(target, a.key).catch((err) => fail(err, 'remove'));
        }
      },

      applyList(entries, kind) {
        // The snapshot is authoritative for one kind of draft, so only that kind's keys are reconciled.
        const listed = new Set(entries.map((e) => e.draftKey));
        for (const e of entries) keyKinds.set(e.draftKey, kind);
        for (const key of Object.keys(get().byKey)) {
          if (!listed.has(key) && keyKinds.get(key) === kind)
            get().applyAttachmentsChanged(key, []);
        }
        for (const e of entries) get().applyAttachmentsChanged(e.draftKey, e.attachments);
      },

      applyAttachmentsChanged(draftKey, attachments) {
        // What is still uploading has no server id yet and a failed upload was never registered, so neither is in the
        // list; only the uploaded entries are reconciled against it.
        const remote = new Map(attachments.map((a) => [a.id, a]));
        edit(draftKey, (current) => {
          const uploaded = current.filter((a) => a.status === 'uploaded');
          for (const a of uploaded) if (!remote.has(a.key)) release(a);
          const kept = uploaded
            .filter((a) => remote.has(a.key))
            .map((a) => ({ ...a, url: remote.get(a.key)!.url }));
          const known = new Set(kept.map((a) => a.key));
          const added = attachments
            .filter((a) => !known.has(a.id))
            .map(
              (ref): Entry => ({
                key: ref.id,
                name: ref.name,
                kind: ref.kind,
                mimeType: ref.mimeType,
                url: ref.url,
                status: 'uploaded',
              }),
            );
          return [...kept, ...added, ...current.filter((a) => a.status !== 'uploaded')];
        });
      },

      _reset() {
        for (const list of Object.values(get().byKey)) for (const a of list) release(a);
        set({ byKey: {} });
        uploading.clear();
        settled.clear();
        keyKinds.clear();
        sentWhileUploading.clear();
        landedAs.clear();
      },
    };
  });

  /** Wait for `key`'s upload to settle, returning the settled entry; undefined if none was started. A Send pressed while the attach-time upload runs waits for it rather than uploading again. */
  const waitForAttachmentUpload = (draftKey: string, key: string): Promise<Entry | undefined> =>
    uploading.get(`${draftKey}::${key}`)?.done ??
    Promise.resolve(settled.get(`${draftKey}::${key}`));

  /** As `waitForAttachmentUpload`, but a failure is consumed: a later attempt starts over. */
  const takeAttachmentUpload = async (
    draftKey: string,
    key: string,
  ): Promise<Entry | undefined> => {
    const done = await waitForAttachmentUpload(draftKey, key);
    if (done?.status === 'failed') settled.delete(`${draftKey}::${key}`);
    return done;
  };

  /** The key a chip now carries: a file that landed after its chip was named takes the server id. */
  const landedKey = (draftKey: string, key: string): string =>
    landedAs.get(`${draftKey}::${key}`) ?? key;

  return {
    useComposerAttachmentStore: store,
    waitForAttachmentUpload,
    takeAttachmentUpload,
    endAttachmentUpload,
    landedKey,
  };
}
