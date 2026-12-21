/**
 * Where the Edit link beside the Skill picker should point, or why there is
 * none (spec/15 § Job editor). Mobile addresses a skill's file through the
 * host files API — hostId + absolute path, no chat in between (spec/03 §
 * Host files) — so unlike web's chat-scoped file browser it reaches a skill
 * anywhere on the host, including a host-wide one under `~/.claude/skills`
 * that sits outside every project folder. NO FALLBACK: a path is never
 * guessed, and a link that would fail is never rendered — the caller shows
 * `reason` instead.
 */
type SkillEditTarget = { hostId: string; path: string } | { reason: string } | null;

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
  // An older host answers without paths at all (the field is optional
  // precisely so it can) — say so rather than construct a path from the name.
  // That is a DIFFERENT case from `paths` being present but missing just this
  // skill's key, which is the normal result for a host-level skill asked
  // about from a host that genuinely doesn't have it.
  if (input.paths === undefined) return { reason: 'host does not report skill files' };
  const path = input.paths[input.skill];
  if (path === undefined) return { reason: 'skill not found on this host' };
  return { hostId: input.hostId, path };
}
