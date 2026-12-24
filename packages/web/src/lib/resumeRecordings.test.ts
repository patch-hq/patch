import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startRecordingLog, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { recordings } from './recordings.js';
import { resumeRecordings } from './resumeRecordings.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';

const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../api/rest.js', () => ({ api: { voiceTranscribe: transcribe } }));

const target = { kind: 'composer' as const, id: 'c1', label: 'Chat' };
const second = new Int16Array(16000).fill(7);

async function record(id: string, accountId = 'a1', extra = {}) {
  const log = startRecordingLog(
    recordings.store,
    { id, accountId, startedAt: Date.now(), target, sendAfter: false, landed: false, ...extra },
    (e) => {
      throw e;
    },
  );
  log.write(second);
  log.write(second);
  await log.end();
}

describe('a recording on the device when the page opens', () => {
  beforeEach(async () => {
    usePresenceStore.setState({ accountId: 'a1' });
    useComposerDraftStore.getState().setDraft('c1', '');
    useDictationSessionStore.setState({ session: null });
    transcribe.mockReset();
    for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  });

  it('is read, lands its words once in the chat it was dictated into, and is removed', async () => {
    await record('r1');
    transcribe.mockResolvedValue({ transcript: ' hello there ' });
    await resumeRecordings();
    expect(useComposerDraftStore.getState().get('c1')).toBe('hello there');
    expect(await recordings.store.list('a1')).toEqual([]);
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it('is kept, and said so, when it cannot be read; Retry reads it again', async () => {
    await record('r1');
    transcribe.mockRejectedValueOnce(new Error('offline'));
    await resumeRecordings();
    const s = useDictationSessionStore.getState().session!;
    expect(s.phase).toBe('error');
    expect(s.error).toBe('Not read: offline');
    expect(await recordings.store.list('a1')).toHaveLength(1);
    transcribe.mockResolvedValue({ transcript: 'back again' });
    s.controls.retry!();
    await vi.waitFor(() => expect(useComposerDraftStore.getState().get('c1')).toBe('back again'));
    await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
  });

  it('only has its audio removed when its words had already landed', async () => {
    await record('r1', 'a1', { landed: true });
    await resumeRecordings();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a1')).toEqual([]);
  });

  it("leaves another account's recording alone", async () => {
    await record('r1', 'a2');
    await resumeRecordings();
    expect(transcribe).not.toHaveBeenCalled();
    expect(await recordings.store.list('a2')).toHaveLength(1);
    await recordings.store.remove('r1');
  });

  it('is thrown away by Discard', async () => {
    await record('r1');
    transcribe.mockRejectedValue(new Error('offline'));
    await resumeRecordings();
    useDictationSessionStore.getState().session!.controls.cancel();
    await vi.waitFor(async () => expect(await recordings.store.list('a1')).toEqual([]));
    expect(useComposerDraftStore.getState().get('c1')).toBe('');
  });
});
