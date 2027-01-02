// What a computer's agent asks for under the chat's permission mode and its own tools: the host raises these.
// A card for one carries no details: what the agent's own tool was given is drawn from its arguments
// (`requestView`), whatever its size. The subject is what the title and the levels need.

import { request, str, strict } from '../define.js';

/**
 * What a chat's level for one of these is, in a person's words, and exactly as wide: every tool that runs a command,
 * every tool that writes a file, every way of opening a web page, and the whole of one connected server. `tool` is
 * the tool that asked, for an app that draws it; the host keys the level by the request, and by the server's own
 * identity for a connected tool, never by a name.
 */
const asked = { tool: str };
const family = { group: 'files', reach: 'chat', subject: strict(asked), byTerminal: true } as const;

export const FILE_REQUESTS = {
  'command.run': request({ ...family, allows: 'run commands', title: 'Run a command' }),
  'edit.file': request({ ...family, allows: 'change files', title: 'Change a file' }),
  'web.open': request({ ...family, allows: 'open web pages', title: 'Open a web page' }),
  'tool.use': request({
    group: 'files',
    reach: 'chat',
    byTerminal: true,
    /** `server` is the connected tool as a person knows it ("Linear"), `tool` what it was asked to do ("Linear: create issue"). */
    subject: strict({ tool: str, server: str }),
    allows: (s) => `use ${s.server}`,
    title: 'Use a connected tool',
  }),
  'plan.start': request({
    group: 'files',
    allows: '',
    byTerminal: true,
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
