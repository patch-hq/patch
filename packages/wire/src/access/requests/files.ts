// What a computer's agent asks for under the chat's permission mode and its own tools: the host raises these.

import { z } from 'zod';
import { optStr, path, quote, request, str, strict, text } from '../define.js';

const only = (allows: string) => ({ group: 'files', allows, reach: 'chat' }) as const;

export const FILE_REQUESTS = {
  'command.run': request({
    ...only('run commands'),
    title: 'Run a command',
    subject: strict({ command: str }),
    details: (s) => quote('Command', s.command),
  }),
  'edit.file': request({
    ...only('change files'),
    title: 'Change a file',
    subject: strict({ file: str, change: optStr }),
    details: (s) => [...path('File', s.file), ...quote('Change', s.change)],
  }),
  'web.open': request({
    ...only('open web pages'),
    title: 'Open a web page',
    subject: strict({ page: str }),
    details: (s) => text('Page', s.page),
  }),
  'tool.use': request({
    ...only('use connected tools'),
    title: 'Use a connected tool',
    /** What the tool was given, as labelled values. */
    subject: strict({
      tool: str,
      given: z.array(strict({ label: str, value: z.string() })).max(12),
    }),
    details: (s) => [...text('Tool', s.tool), ...s.given.flatMap((g) => quote(g.label, g.value))],
  }),
  'plan.start': request({
    group: 'files',
    allows: 'start on plans',
    title: 'Start on this plan',
    buttons: { yes: 'Start', no: 'Keep planning' },
    subject: strict({ plan: str }),
    details: (s) => quote('Plan', s.plan),
  }),
  'folder.trust': request({
    group: 'files',
    allows: 'trust folders',
    title: 'Trust this folder',
    buttons: { yes: 'Trust', no: 'Not now' },
    subject: strict({ folder: str, computer: optStr }),
    details: (s, n) => [
      ...text('Computer', s.computer && n.computer(s.computer)),
      ...path('Folder', s.folder),
      ...text('Loads', 'Settings, hooks, tools and skills'),
    ],
  }),
};
