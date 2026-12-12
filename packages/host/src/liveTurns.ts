// The turns running in this process, and whether this process is going down.

/**
 * What this process must let go of, not end, as it exits: a Claude turn
 * (`DurableTurn`) or a Codex one (`codexDurable.ts`).
 */
export interface LiveTurn {
  readonly chatId: string;
  /** What its runner's directory is named, where that is not the chat's id. */
  readonly dirName?: string;
  readonly runnerUp: boolean;
  persistConsumed(): void;
  detach(): void;
}
const liveTurns = new Set<LiveTurn>();

export function registerLiveTurn(turn: LiveTurn): void {
  liveTurns.add(turn);
}
export function unregisterLiveTurn(turn: LiveTurn): void {
  liveTurns.delete(turn);
}
/** Whether this process is going down and must leave runners alone. */
export function isDetachingDurableTurns(): boolean {
  return detaching;
}
/**
 * Set as this process goes (graceful shutdown, a crash, an install's
 * restart). From then on nothing may kill a runner: the SDK's own exit hook
 * SIGTERMs every process it spawned, and here that would be the very turn
 * that is meant to carry on.
 */
let detaching = false;

// Registered when this module loads — before the SDK, which registers its own
// exit hook on its first spawn — so `detaching` is already set when the SDK's
// hook calls `kill` on each of our processes.
process.on('exit', () => {
  detaching = true;
  for (const t of liveTurns) t.persistConsumed();
});

/**
 * Let go of every turn without ending it, ahead of this process exiting. Each
 * runner keeps its claude going and the next host reattaches. After this the
 * SDK receives nothing more, so the turns stop being handled here at a point
 * `consumed.json` records exactly.
 */
export function detachDurableTurns(): number {
  detaching = true;
  for (const t of liveTurns) t.detach();
  return liveTurns.size;
}

/** Whether `chatId`'s runner directory `dirName` has a turn running under a runner right now. */
export function hasDurableTurn(chatId: string, dirName = chatId): boolean {
  for (const t of liveTurns)
    if (t.chatId === chatId && (t.dirName ?? chatId) === dirName && t.runnerUp) return true;
  return false;
}

/** Test hook: forget a previous detach, as a fresh process would. */
export function resetDurableTurnsForTest(): void {
  detaching = false;
  liveTurns.clear();
}
