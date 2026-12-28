import { describe, it, expect, vi } from 'vitest';
import {
  branchChain,
  buildTrackNav,
  placeTrackNav,
  switchTrack,
  trackFilter,
} from '../src/branch-track.js';
import { rootBranchId } from '../src/index.js';

const graph = [
  { branchId: 'main', parentBranchId: null, forkFromSeq: null },
  { branchId: 'edit', parentBranchId: 'main', forkFromSeq: 4 },
  { branchId: 'side', parentBranchId: 'edit', forkFromSeq: 2, sideThread: true as const },
];

describe('branch tracks (spec/04 § Branching)', () => {
  it('chains a branch to the root, each ancestor bounded by its fork point', () => {
    expect(branchChain(graph, 'edit')).toEqual([
      { branchId: 'edit', upperBound: Infinity },
      { branchId: 'main', upperBound: 3 },
    ]);
    // A fork point inherited from further up keeps capping every ancestor.
    expect(branchChain(graph, 'side')).toEqual([
      { branchId: 'side', upperBound: Infinity },
      { branchId: 'edit', upperBound: 2 },
      { branchId: 'main', upperBound: 2 },
    ]);
  });

  it('names nothing for a branch the graph does not hold', () => {
    expect(branchChain(graph, 'nope')).toEqual([]);
    expect(trackFilter(graph, 'nope')(0, 'main')).toBe(false);
  });

  it('tests whether an entry belongs to a track', () => {
    const onEdit = trackFilter(graph, 'edit');
    expect(onEdit(3, 'main')).toBe(true);
    expect(onEdit(4, 'main')).toBe(false); // the edited message is replaced
    expect(onEdit(9, 'edit')).toBe(true);
    expect(onEdit(5, 'side')).toBe(false);
  });
});

describe('placeTrackNav — which turn carries a fork point switcher', () => {
  const branches = [
    { branchId: 'b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 0 },
    { branchId: 'b1', parentBranchId: 'b0', forkFromSeq: 4, label: 'edit 1', createdAt: 1 },
    { branchId: 'b2', parentBranchId: 'b1', forkFromSeq: 9, label: 'edit 2', createdAt: 2 },
  ];
  const user = (seq: number) => ({
    seq,
    kind: 'message',
    role: 'user',
  });

  it('a fork of a fork: only the turn that replaced the other edit carries the switcher', () => {
    // On b2 the first edit's replacement (seq 9) is itself replaced (seq 12).
    const nav = buildTrackNav(branches, 'b2');
    const placed = placeTrackNav(nav, branches, 'b2', [user(2), user(12)]);
    expect(placed.get(12)).toMatchObject({ index: 1, total: 2, prevBranchId: 'b1' });
    expect(placed.has(2)).toBe(false);
    expect(placed.get(12)).not.toBe(placed.get(4));
  });

  it('an edit kept under a later fork keeps its own switcher', () => {
    // b2 forked at seq 11, after b1's replacement at seq 9, so seq 9 stays.
    const kept = [branches[0]!, branches[1]!, { ...branches[2]!, forkFromSeq: 11 }];
    const nav = buildTrackNav(kept, 'b2');
    const placed = placeTrackNav(nav, kept, 'b2', [user(2), user(9), user(14)]);
    expect(placed.get(9)).toMatchObject({ index: 1, total: 2, prevBranchId: 'b0' });
    expect(placed.get(14)).toMatchObject({ index: 1, total: 2, prevBranchId: 'b1' });
  });
});

describe('switchTrack', () => {
  it('asks for the track, then replays the chat', () => {
    const calls: string[] = [];
    const ws = {
      send: vi.fn((m: { type: string }) => calls.push(m.type)),
      restartHistory: vi.fn(() => calls.push('restart')),
    };
    switchTrack(ws, 'c1', 'b2');
    expect(ws.send).toHaveBeenCalledWith({
      type: 'chat.branch_switch_request',
      chatId: 'c1',
      branchId: 'b2',
    });
    expect(ws.restartHistory).toHaveBeenCalledWith('c1');
    expect(calls).toEqual(['chat.branch_switch_request', 'restart']);
  });

  it('does not replay when the request throws', () => {
    const ws = {
      send: () => {
        throw new Error('closed');
      },
      restartHistory: vi.fn(),
    };
    expect(() => switchTrack(ws, 'c1', 'b2')).toThrow('closed');
    expect(ws.restartHistory).not.toHaveBeenCalled();
  });
});

describe("a chat's main branch", () => {
  it('keeps the id every stored chat already has: the chat id and -b0', () => {
    expect(rootBranchId('chat_1')).toBe('chat_1-b0');
  });
});
