// The one refusal a host or an agent gets for an action that belongs to a
// person on a surface. Every transport (REST, the host bridges, the CLI, the
// MCP tools) answers with this shape so a job or skill that hits it fails
// visibly, naming what it tried.

export const NEEDS_PERSON_ERROR = 'needs_person';

export interface NeedsPerson {
  error: typeof NEEDS_PERSON_ERROR;
  message: string;
}

/** `action` names what was tried, e.g. `PATCH /api/settings` or `change a job on another host`. */
export function needsPerson(action: string): NeedsPerson {
  return {
    error: NEEDS_PERSON_ERROR,
    message: `${action} needs a person on a surface: a host or an agent cannot do this`,
  };
}
