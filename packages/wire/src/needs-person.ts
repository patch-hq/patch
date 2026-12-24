// The one refusal a host or an agent gets for an action that belongs to a
// person on a surface. Every transport (REST, the host bridges, the CLI, the
// MCP tools) answers with this shape so a job or skill that hits it fails
// visibly, naming what it tried.

export const NEEDS_PERSON_ERROR = 'needs_person';

export interface NeedsPerson {
  error: typeof NEEDS_PERSON_ERROR;
  message: string;
}

/** `action` names what was tried, e.g. `PATCH /api/settings`. */
export function needsPerson(action: string): NeedsPerson {
  return {
    error: NEEDS_PERSON_ERROR,
    message: `${action} needs a person on a surface: a host or an agent cannot do this`,
  };
}

export const HOST_ONLY_ERROR = 'host_only';

/** The refusal of an agent for what a person may do at any host's command line as well as on a surface. */
export function hostOnlyRefusal(action: string): {
  error: typeof HOST_ONLY_ERROR;
  message: string;
} {
  return {
    error: HOST_ONLY_ERROR,
    message: `${action} is done by a person, at a host's command line or on a Patch surface. An agent cannot do it.`,
  };
}
