// A stand-in for the server in tests that drive a host's edit and side-thread
// calls directly: the server finds the fork point from ITS record and sends it
// with the request; here the host's own log, which these tests also fill, plays
// that record. The host itself never does this (spec/04 § Forking).

import { forkPointIndex, type BranchEntry, type WireEvent } from '@patch/wire';
import { readTrackRecords } from '../src/readTrack.js';

type Daemon = {
  branches: {
    fork(req: Record<string, unknown>): Promise<void>;
    sideChat(req: Record<string, unknown>): Promise<void>;
  };
};
type Internals = {
  opts: { metaStore: { read(chatId: string): unknown } };
  chatLog: unknown;
  chatState: Map<string, { model?: string }>;
  branches: { graph(chatId: string): { activeBranchId: string } };
};

function pointOf(d: Daemon, chatId: string, seq: number, kind: 'edit' | 'side', branchId?: string) {
  const inner = d as unknown as Internals;
  const meta = inner.opts.metaStore.read(chatId);
  if (!meta) return undefined;
  const track = branchId ?? inner.branches.graph(chatId).activeBranchId;
  const records = readTrackRecords(inner.chatLog as never, chatId, meta as never, track).filter(
    (r) => r.rec.k === 'event',
  );
  const entries: BranchEntry[] = records.map((r) => {
    const ev = (r.rec as { event: WireEvent }).event as { type: string; role?: string };
    return {
      type: ev.type,
      ...(ev.role !== undefined ? { role: ev.role } : {}),
      ...(r.nativeRef ? { branchable: true } : {}),
    };
  });
  const index = records.findIndex((r) => r.seq === seq);
  if (index < 0)
    return kind === 'edit' && seq === 0 && records.length === 0
      ? { throughNativeId: null }
      : undefined;
  const point = forkPointIndex(kind, entries, index, inner.chatState.get(chatId)?.model);
  if (point === null) return undefined;
  if (point === 'empty') return { throughNativeId: null };
  const ref = records[point]!.nativeRef!;
  return { throughNativeId: ref.id, fromSessionId: ref.sessionId };
}

export function forkAt(d: Daemon, req: { chatId: string; seq: number } & Record<string, unknown>) {
  const forkPoint = pointOf(d, req.chatId, req.seq, 'edit');
  return d.branches.fork({ ...req, ...(forkPoint ? { forkPoint } : {}) });
}

export function sideAt(d: Daemon, req: { chatId: string; seq: number } & Record<string, unknown>) {
  const forkPoint = pointOf(d, req.chatId, req.seq, 'side', req.branchId as string | undefined);
  return d.branches.sideChat({ ...req, ...(forkPoint ? { forkPoint } : {}) });
}
