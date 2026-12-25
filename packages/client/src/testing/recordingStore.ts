import type { RecordingMeta, RecordingStore } from '../recordings/log.js';

/** A recording store held in memory, for tests; `breakWrites` makes the next appends fail as a full disk does. */
export function memoryRecordingStore<T = unknown>(): RecordingStore<T> & {
  breakWrites(error: Error): void;
} {
  const metas = new Map<string, RecordingMeta<T>>();
  const audio = new Map<string, Int16Array[]>();
  let broken: Error | null = null;
  return {
    breakWrites: (error) => void (broken = error),
    async create(meta) {
      metas.set(meta.id, meta);
      audio.set(meta.id, []);
    },
    async append(id, pcm) {
      if (broken) throw broken;
      audio.get(id)!.push(pcm.slice());
    },
    async read(id) {
      const parts = audio.get(id)!;
      const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    },
    async patch(id, change) {
      metas.set(id, { ...metas.get(id)!, ...change });
    },
    async list(accountId) {
      return [...metas.values()].filter((m) => m.accountId === accountId);
    },
    async remove(id) {
      metas.delete(id);
      audio.delete(id);
    },
  };
}
