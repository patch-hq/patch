/**
 * Save-conflict check (spec/14 § File browser — save conflicts). Zed's model:
 * no merge, no OT/CRDT — a save either lands cleanly or the user is asked to
 * choose, explicitly, between the two whole-file outcomes.
 *
 * `baseline` is the on-disk content the open draft was FIRST typed against
 * (`BrowseChatState.draftBaseline`); `onDisk` is what a fresh read says is
 * there right now; `draft` is what Save is about to write. A conflict exists
 * only when the disk has genuinely moved AND that move isn't already the
 * exact bytes this save would produce anyway:
 *
 *   - `onDisk === baseline` → nothing else touched the file since this draft
 *     started. A plain, ordinary save.
 *   - `onDisk === draft` → the file already reads exactly what would be
 *     written (e.g. a duplicate save, or another surface wrote the identical
 *     content). Nothing would actually be lost by proceeding.
 *   - otherwise → the disk holds bytes neither this draft's starting point
 *     nor its ending point — someone else's edit is sitting there, and
 *     overwriting it silently would be real data loss.
 */
export function detectSaveConflict(params: {
  baseline: string;
  onDisk: string;
  draft: string;
}): boolean {
  const { baseline, onDisk, draft } = params;
  if (onDisk === baseline) return false;
  if (onDisk === draft) return false;
  return true;
}
