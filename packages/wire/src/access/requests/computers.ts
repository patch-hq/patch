import { z } from 'zod';
import { computerName, optStr, path, quote, request, str, strict, text, WHO } from '../define.js';

const patch = { group: 'patch', ...WHO.patch } as const;
const on = { computer: str };
const onComputer = (s: { computer: string }, n: Parameters<typeof computerName>[0]) =>
  text('Computer', computerName(n, s.computer));

const file = (does: string) => ({
  ...patch,
  subject: strict({ ...on, path: str, content: optStr }),
  details: (
    s: { computer: string; path: string; content?: string | undefined },
    n: Parameters<typeof computerName>[0],
  ) => [
    ...onComputer(s, n),
    ...path('File', s.path),
    ...quote('Writes', does === 'write' ? s.content : undefined),
  ],
});

export const COMPUTER_REQUESTS = {
  'computers.see': request({
    ...patch,
    title: 'See your computers and settings',
    subject: strict({ computer: optStr, what: str }),
    details: (s, n) => [
      ...text('Computer', s.computer && computerName(n, s.computer)),
      ...text('Sees', s.what),
    ],
  }),
  'file.read': request({ ...file('read'), title: 'Read a file on another computer' }),
  'file.write': request({ ...file('write'), title: 'Write a file on another computer' }),
  'file.delete': request({ ...file('delete'), title: 'Delete a file on another computer' }),
  'computer.change': request({
    ...patch,
    title: 'Change a computer',
    subject: strict({ ...on, change: str, folder: optStr }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Change', s.change),
      ...path('Folder', s.folder),
    ],
  }),
  'computer.update': request({
    ...patch,
    title: 'Update Patch on a computer',
    subject: strict({ ...on, force: z.boolean().optional(), stops: optStr }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Forced', s.force ? 'Yes' : undefined),
      ...text('Stops', s.stops),
    ],
  }),
  'computer.stop': request({
    ...patch,
    title: 'Stop Patch on a computer',
    subject: strict({ ...on, stops: optStr }),
    details: (s, n) => [...onComputer(s, n), ...text('Stops', s.stops)],
  }),
  'history.clear': request({
    ...patch,
    title: 'Clear old chat history',
    subject: strict({
      ...on,
      scope: z.enum(['archived', 'archived-and-errored', 'all-idle', 'lost']),
    }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text(
        'Clears',
        {
          archived: "Archived chats' session history",
          'archived-and-errored': "Archived and errored chats' session history",
          'all-idle': "Session history of every chat that isn't running",
          lost: "Lost chats from the computer's records",
        }[s.scope],
      ),
    ],
  }),
  'tool.add': request({
    ...patch,
    title: 'Add a connected tool',
    subject: strict({
      ...on,
      server: str,
      folder: optStr,
      /** The settings file it is written to. */
      file: optStr,
      command: optStr,
      environment: optStr,
    }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Tool', s.server),
      ...path('Folder', s.folder),
      ...path('File', s.file),
      ...quote('Runs', s.command),
      ...quote('Environment', s.environment),
    ],
  }),
  'computer.tool': request({
    ...patch,
    title: 'Use a connected tool',
    subject: strict({ ...on, server: str, tool: str, arguments: optStr }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Tool', `${s.server}: ${s.tool}`),
      ...quote('Arguments', s.arguments),
    ],
  }),
  'computer.add': request({
    group: 'accounts',
    ...WHO.accounts,
    title: 'Add a computer',
    subject: strict({ account: optStr }),
    details: (s) => text('Account', s.account),
  }),
  'computer.remove': request({
    group: 'accounts',
    ...WHO.accounts,
    title: 'Remove a computer',
    subject: strict(on),
    details: onComputer,
  }),
};
