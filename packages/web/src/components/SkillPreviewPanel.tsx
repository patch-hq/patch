// The composer's `/` skill autocomplete preview panel (spec/14 § Skill
// autocomplete). Renders what the highlighted row's skill (or built-in
// command) IS before it runs: its full description, the rest of its
// frontmatter. A standalone component so it can be dropped beside the list
// (desktop) or above it (mobile) without the caller reasoning about frontmatter
// shape.
//
// NO FALLBACK: a skill with no frontmatter at all shows only its name — never
// an invented description or a "no description" filler line (spec/14 § Skill
// autocomplete).

import type { JSX } from 'react';

/** The highlighted (or touched) row this panel previews. */
export interface SkillPreviewItem {
  name: string;
  isBuiltin: boolean;
  /** A built-in's one-line description — declared in code, not frontmatter,
   *  so it rides along on the item rather than through the `frontmatter` map. */
  description?: string;
}

export interface SkillPreviewPanelProps {
  item: SkillPreviewItem | undefined;
  /** Each skill's whole frontmatter block, keyed by name then by field. */
  frontmatter: Record<string, Record<string, string>> | undefined;
}

/** Frontmatter fields already shown elsewhere in the panel (or the row above
 *  it) — excluded from the "rest of the frontmatter" list so nothing repeats. */
const SHOWN_ELSEWHERE = new Set(['name', 'description']);

export function SkillPreviewPanel({
  item,
  frontmatter,
}: SkillPreviewPanelProps): JSX.Element | null {
  if (!item) return null;

  // The description is the SAME one the row above already resolved (from
  // `descriptions`, kept for a host too old to send `frontmatter` at all) —
  // not re-read from `frontmatter`, so an older host's panel still shows it.
  // A built-in has no `.claude/skills` file and therefore no frontmatter.
  const description = item.description;
  const fields = item.isBuiltin ? undefined : frontmatter?.[item.name];
  const extraFields = fields
    ? Object.entries(fields).filter(([key]) => !SHOWN_ELSEWHERE.has(key))
    : [];

  return (
    <div className="composer-skill-preview" data-testid="composer-skill-preview">
      <p className="composer-skill-preview-name">{item.name}</p>
      {description ? (
        <p className="composer-skill-preview-desc" data-testid="composer-skill-preview-desc">
          {description}
        </p>
      ) : null}
      {extraFields.length > 0 ? (
        <dl className="composer-skill-preview-fields" data-testid="composer-skill-preview-fields">
          {extraFields.map(([key, value]) => (
            <div key={key} className="composer-skill-preview-field">
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
