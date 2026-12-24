import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorCopy, type DraftAttachmentRef } from '@patch/wire';
import { attachmentKindForMime, NO_ATTACHMENTS, type AttachmentTarget } from '../../src/index.js';
import { attachments, draftFiles, toasts, type TestFile } from '../memory.js';

const { useComposerAttachmentStore, waitForAttachmentUpload, takeAttachmentUpload, landedKey } =
  attachments;
const store = () => useComposerAttachmentStore.getState();
const chat: AttachmentTarget = { kind: 'chat', chatId: 'c' };
const draft: AttachmentTarget = { kind: 'new-chat-draft', draftId: 'd' };
const png: TestFile = { name: 'p.png', mimeType: 'image/png' };
const txt: TestFile = { name: 't.txt', mimeType: 'text/plain' };
const ref = (id: string, extra: Partial<DraftAttachmentRef> = {}): DraftAttachmentRef => ({
  id,
  name: id,
  kind: 'file',
  mimeType: 'text/plain',
  url: `/u/${id}`,
  ...extra,
});
const keys = (draftKey = 'c') => (store().byKey[draftKey] ?? []).map((a) => `${a.key}:${a.status}`);
/** Hold the next upload until the test lets it land or fail. */
const held = () => {
  let land!: (r: DraftAttachmentRef) => void;
  let fail!: (e: Error) => void;
  draftFiles.upload = () =>
    new Promise((resolve, reject) => {
      land = (r) => resolve({ ref: r });
      fail = reject;
    });
  return { land: (r: DraftAttachmentRef) => land(r), fail: (e: Error) => fail(e) };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => vi.useRealTimers());

describe('attaching', () => {
  it('shows a file as uploading at once, with a preview for images, then as uploaded', async () => {
    const up = held();
    store().attach('c', chat, [png, txt, txt]);
    expect(store().byKey['c']?.map((a) => [a.status, a.kind, a.previewUrl])).toEqual([
      ['uploading', 'image', 'blob:p.png'],
      ['uploading', 'file', undefined],
      ['uploading', 'file', undefined],
    ]);
    expect(new Set(store().byKey['c']?.map((a) => a.key)).size).toBe(3);
    up.land(ref('srv1'));
    await settle();
    expect(keys()[2]).toBe('srv1:uploaded');
    expect(store().byKey['c']?.[2]).toMatchObject({ url: '/u/srv1', name: 'srv1', kind: 'file' });
    store().attach('c', chat, []);
    expect(NO_ATTACHMENTS).toEqual([]);
    expect(attachmentKindForMime('IMAGE/png')).toBe('image');
  });

  it('keeps a failed upload with its file, says so, and uploads it again on retry', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    up.fail(new Error('down'));
    await settle();
    expect(keys()).toEqual([`${key}:failed`]);
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.failed('upload')]);
    store().retry('c', chat, 'nothing');
    store().retry('c', chat, key);
    expect(keys()).toEqual([`${key}:uploading`]);
    draftFiles.upload = async () => ({ ref: ref('srv') });
    store().retry('c', chat, key);
    await settle();
    expect(keys()).toEqual(['srv:uploaded']);
  });

  it('ends an upload still waiting to go when its chip is removed, replaced or discarded, and says nothing', async () => {
    const signals: AbortSignal[] = [];
    draftFiles.upload = (_target, _file, _key, signal) => {
      signals.push(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    };
    const ended = () => signals.map((s) => s.aborted);
    store().attach('c', chat, [txt, txt]);
    const [first, second] = store().byKey['c']!.map((a) => a.key) as [string, string];
    store().remove('c', chat, first);
    expect(ended()).toEqual([true, false]);
    store().replaceFile('c', chat, second, png);
    expect(ended()).toEqual([true, true, false]);
    await settle();
    expect(keys().map((k) => k.split(':')[1])).toEqual(['uploading']);
    expect(store().byKey['c']![0]!.key).not.toBe(second);
    store().discardAll('c', chat);
    await settle();
    expect(ended()).toEqual([true, true, true]);
    expect(toasts.errors).toEqual([]);
  });

  it('names a file without a name by its kind, and leaves others alone when one fails or retries', async () => {
    const up = held();
    store().attach('c', chat, [{ name: '', mimeType: 'text/plain' }, txt]);
    expect(store().byKey['c']?.[0]?.name).toBe('file');
    up.fail(new Error('down'));
    await settle();
    expect(keys().map((k) => k.split(':')[1])).toEqual(['uploading', 'failed']);
    store().retry('c', chat, store().byKey['c']![1]!.key);
    expect(keys().map((k) => k.split(':')[1])).toEqual(['uploading', 'uploading']);
  });

  it('forgets an upload that lands after the store was cleared', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    store()._reset();
    up.land(ref('late'));
    await settle();
    expect(await waitForAttachmentUpload('c', key)).toBeUndefined();
    expect(keys()).toEqual([]);
  });

  it('uploads a retried file under the same key', async () => {
    const sent: string[] = [];
    draftFiles.upload = async (_target, _file, key) => {
      sent.push(key);
      if (sent.length === 1) throw new Error('answer lost');
      return { ref: ref('srv') };
    };
    store().attach('c', chat, [txt]);
    await settle();
    store().retry('c', chat, store().byKey['c']![0]!.key);
    await settle();
    expect(sent[1]).toBe(sent[0]);
  });

  it('uploads a new-chat draft’s file to the draft', async () => {
    const upload = vi.fn(async () => ({ ref: ref('srv') }));
    draftFiles.upload = upload;
    store().attach('d', draft, [txt]);
    await settle();
    expect(upload).toHaveBeenCalledWith(draft, txt, expect.any(String), expect.any(AbortSignal));
  });
});

describe('removing', () => {
  it('deletes what uploaded and only drops what is still uploading', async () => {
    const remove = vi.fn(async () => undefined);
    draftFiles.remove = remove;
    store().attach('c', chat, [txt]);
    await settle();
    store().remove('c', chat, 'srv-t.txt');
    expect(remove).toHaveBeenCalledWith(chat, 'srv-t.txt');
    expect(keys()).toEqual([]);
    held();
    store().attach('c', chat, [png]);
    store().remove('c', chat, store().byKey['c']![0]!.key);
    store().remove('c', chat, 'missing');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(draftFiles.released).toEqual(['blob:p.png']);
  });

  it('says so when the delete fails', async () => {
    draftFiles.remove = async () => {
      throw new Error('no');
    };
    store().attach('c', chat, [txt]);
    await settle();
    store().remove('c', chat, 'srv-t.txt');
    await settle();
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.failed('remove')]);
  });

  it('discards every entry, deleting what uploaded', async () => {
    const remove = vi.fn(async () => undefined);
    draftFiles.remove = remove;
    store().attach('c', chat, [png]);
    await settle();
    held();
    store().attach('c', chat, [txt]);
    store().discardAll('c', chat);
    expect(keys()).toEqual([]);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(draftFiles.released).toEqual(['blob:p.png']);
  });
});

describe('replacing a file', () => {
  it('swaps the file in place, deletes the old copy and uploads again', async () => {
    const remove = vi.fn(async () => undefined);
    draftFiles.remove = remove;
    store().attach('c', chat, [png, txt]);
    await settle();
    store().replaceFile('c', chat, 'srv-p.png', { name: 'edited.png', mimeType: 'image/png' });
    expect(store().byKey['c']?.map((a) => a.name)).toEqual(['edited.png', 't.txt']);
    expect(remove).toHaveBeenCalledWith(chat, 'srv-p.png');
    await settle();
    expect(keys()).toEqual(['srv-edited.png:uploaded', 'srv-t.txt:uploaded']);
    expect(draftFiles.released).toEqual(['blob:p.png']);
  });

  it('says so when the old copy cannot be deleted, and still uploads the new one', async () => {
    store().attach('c', chat, [txt]);
    await settle();
    draftFiles.remove = async () => {
      throw new Error('no');
    };
    store().replaceFile('c', chat, 'srv-t.txt', txt);
    await settle();
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.failed('remove')]);
    expect(keys()).toEqual(['srv-t.txt:uploaded']);
  });

  it('says so when a discarded upload cannot be deleted', async () => {
    store().attach('c', chat, [txt]);
    await settle();
    draftFiles.remove = async () => {
      throw new Error('no');
    };
    store().discardAll('c', chat);
    await settle();
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.failed('remove')]);
  });
});

describe('a file replaced while it uploads', () => {
  it('is settled by the newer upload, not the first one finishing', async () => {
    const first = held();
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    const second = held();
    store().replaceFile('c', chat, key, png);
    const newer = store().byKey['c']![0]!.key;
    const remove = vi.fn(async () => undefined);
    draftFiles.remove = remove;
    store().replaceFile('c', chat, 'missing', png);
    expect(toasts.errors.map((e) => e.title)).toEqual([errorCopy.failed('annotate')]);
    first.land(ref('old'));
    await settle();
    expect(remove).toHaveBeenCalledWith(chat, 'old');
    expect(keys()).toEqual([`${newer}:uploading`]);
    second.land(ref('new'));
    expect(await waitForAttachmentUpload('c', newer)).toMatchObject({ key: 'new' });
    await settle();
    expect(keys()).toEqual(['new:uploaded']);
  });
});

describe('what the server tells us', () => {
  it('seeds a kind of draft from its snapshot and clears those it no longer lists', () => {
    store().applyList([{ draftKey: 'c', attachments: [ref('a')] }], 'chat');
    store().applyList([{ draftKey: 'd', attachments: [ref('b')] }], 'new-chat-draft');
    store().applyList([], 'new-chat-draft');
    expect(keys('c')).toEqual(['a:uploaded']);
    expect(keys('d')).toEqual([]);
    store().applyList([], 'chat');
    expect(keys('c')).toEqual([]);
  });

  it('reconciles an uploaded list with the server’s, leaving what is still uploading or failed', async () => {
    store().attach('c', chat, [png]);
    await settle();
    held();
    store().attach('c', chat, [txt]);
    store().applyAttachmentsChanged('c', [ref('srv-p.png', { url: '/new/url' }), ref('theirs')]);
    expect(keys().map((k) => k.split(':')[1])).toEqual(['uploaded', 'uploaded', 'uploading']);
    expect(store().byKey['c']?.[0]).toMatchObject({ url: '/new/url', previewUrl: 'blob:p.png' });
    store().applyAttachmentsChanged('c', []);
    expect(keys().map((k) => k.split(':')[1])).toEqual(['uploading']);
    expect(draftFiles.released).toEqual(['blob:p.png']);
  });

  it('shows one chip when the server’s broadcast beats the upload’s own response', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    store().applyAttachmentsChanged('c', [ref('srv')]);
    up.land(ref('srv'));
    await settle();
    expect(keys()).toEqual(['srv:uploaded']);
    expect(store().byKey['c']![0]!.file).toEqual(txt);
  });
});

describe('sending', () => {
  it('takes nothing from a draft with no files', () => {
    expect(store().detach('none', ['x'])).toEqual([]);
    expect(store().detachAll('none')).toEqual([]);
  });

  it('takes only the named files, so one attached since stays', async () => {
    store().attach('c', chat, [png, txt]);
    await settle();
    const taken = store().detach('c', ['srv-p.png']);
    expect(taken.map((a) => a.key)).toEqual(['srv-p.png']);
    expect(keys()).toEqual(['srv-t.txt:uploaded']);
    expect(
      store()
        .detachAll('c')
        .map((a) => a.key),
    ).toEqual(['srv-t.txt']);
    expect(draftFiles.released).toEqual([]);
  });

  it('names a file by the key it had before it landed', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    const local = store().byKey['c']![0]!.key;
    up.land(ref('srv'));
    await settle();
    expect(landedKey('c', local)).toBe('srv');
    expect(landedKey('c', 'other')).toBe('other');
    expect(
      store()
        .detach('c', [local])
        .map((a) => a.key),
    ).toEqual(['srv']);
  });

  it('leaves the chat draft’s listing once a file sent while uploading lands, and never deletes it', async () => {
    const detach = vi.fn(async () => undefined);
    const remove = vi.fn(async () => undefined);
    draftFiles.detach = detach;
    draftFiles.remove = remove;
    const up = held();
    store().attach('c', chat, [txt]);
    store().detachAll('c');
    up.land(ref('srv'));
    await settle();
    expect(detach).toHaveBeenCalledWith('c', ['srv']);
    expect(remove).not.toHaveBeenCalled();
  });

  it('leaves a new-chat draft’s file alone once it lands, as the draft is promoted whole', async () => {
    const detach = vi.fn(async () => undefined);
    draftFiles.detach = detach;
    const remove = vi.fn(async () => undefined);
    draftFiles.remove = remove;
    const up = held();
    store().attach('d', draft, [txt]);
    store().detachAll('d');
    up.land(ref('srv'));
    await settle();
    expect(detach).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('deletes a file removed while uploading once it lands, saying so if that fails', async () => {
    const remove = vi.fn(async () => {
      throw new Error('no');
    });
    draftFiles.remove = remove;
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const up = held();
    store().attach('c', chat, [txt]);
    store().remove('c', chat, store().byKey['c']![0]!.key);
    up.land(ref('srv'));
    await settle();
    expect(remove).toHaveBeenCalledWith(chat, 'srv');
    expect(error).toHaveBeenCalledWith('draft attachment release:', 'no');
    error.mockRestore();
  });

  it('fails a file taken by a send before its upload failed', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    store().detachAll('c');
    up.fail(new Error('down'));
    expect(await waitForAttachmentUpload('c', key)).toMatchObject({
      status: 'failed',
      name: 't.txt',
    });
    expect(keys()).toEqual([]);
  });
});

describe('a send racing the upload', () => {
  it('waits for the upload in flight, and is told of the settled one when asking late', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    const waiting = waitForAttachmentUpload('c', key);
    up.land(ref('srv'));
    expect(await waiting).toMatchObject({ key: 'srv', status: 'uploaded' });
    expect(await waitForAttachmentUpload('c', key)).toMatchObject({ key: 'srv' });
    expect(await waitForAttachmentUpload('c', 'unknown')).toBeUndefined();
  });

  it('lets a retry start over once a failure was taken', async () => {
    const up = held();
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    up.fail(new Error('down'));
    expect((await takeAttachmentUpload('c', key))?.status).toBe('failed');
    expect(await takeAttachmentUpload('c', key)).toBeUndefined();
    draftFiles.upload = async () => ({ ref: ref('srv2') });
    store().attach('c', chat, [txt]);
    const next = store().byKey['c']![1]!.key;
    await settle();
    expect((await takeAttachmentUpload('c', next))?.status).toBe('uploaded');
    expect((await takeAttachmentUpload('c', next))?.status).toBe('uploaded');
  });

  it('forgets a settled upload when the draft lets go of it', async () => {
    store().attach('c', chat, [txt]);
    const key = store().byKey['c']![0]!.key;
    await settle();
    store().detach('c', [key]);
    expect(await waitForAttachmentUpload('c', key)).toBeUndefined();
  });
});
