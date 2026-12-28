/**
 * Where a skill's name links to: its own file, by host and absolute path, so a
 * host-wide skill under `~/.claude/skills` opens like any other. `reason` says
 * why there is no file to open; null means there is nothing to say yet.
 */
export type SkillEditTarget = { hostId: string; path: string } | { reason: string } | null;

export function resolveSkillEditTarget(input: {
  /** The selected skill's name — empty when none is chosen. */
  skill: string;
  /** Absolute host-side file per skill name, as reported by GET /api/skills. */
  paths: Record<string, string> | undefined;
  /** The action's host — empty when no folder/host is chosen yet. */
  hostId: string;
}): SkillEditTarget {
  // No skill chosen — there is nothing to link to and nothing to explain.
  if (input.skill === '') return null;
  if (input.hostId.trim() === '') return { reason: 'pick a host first' };
  // The skills have not loaded: there is nothing to link to yet.
  if (input.paths === undefined) return null;
  const path = input.paths[input.skill];
  if (path === undefined) return { reason: 'skill not found on this host' };
  return { hostId: input.hostId, path };
}
