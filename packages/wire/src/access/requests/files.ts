// What a computer's agent asks for under the chat's permission mode and its own tools: the host raises these.
// A card for one carries no details: what the agent's own tool was given is drawn from its arguments
// (`requestView`), whatever its size. The subject is what the title and the levels need.

import { request, str, strict } from '../define.js';

/** `tool`: the name the host's session allow is keyed by, so that "Let this chat use X" is exactly what it grants. */
const byTool = { tool: str };
const only = {
  group: 'files',
  allows: (s: { tool: string }) => `use ${s.tool}`,
  reach: 'chat',
  subject: strict(byTool),
} as const;

export const FILE_REQUESTS = {
  'command.run': request({ ...only, title: 'Run a command' }),
  'edit.file': request({ ...only, title: 'Change a file' }),
  'web.open': request({ ...only, title: 'Open a web page' }),
  'tool.use': request({ ...only, title: 'Use a connected tool' }),
  'plan.start': request({
    group: 'files',
    allows: '',
    title: 'Start on this plan',
    buttons: { yes: 'Start', no: 'Keep planning' },
    subject: strict({}),
  }),
  'folder.trust': request({
    group: 'files',
    allows: '',
    title: 'Trust this folder',
    buttons: { yes: 'Trust', no: 'Not now' },
    subject: strict({}),
  }),
};
