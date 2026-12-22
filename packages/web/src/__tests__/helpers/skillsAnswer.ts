import type { api } from '../../api/rest.js';

type SkillsAnswer = Awaited<ReturnType<typeof api.skills>>;

/** What `/api/skills` answers: the names, and each skill's file, description and frontmatter. */
export function skillsAnswer(skills: string[], rest: Partial<SkillsAnswer> = {}): SkillsAnswer {
  return { skills, paths: {}, descriptions: {}, frontmatter: {}, ...rest };
}
