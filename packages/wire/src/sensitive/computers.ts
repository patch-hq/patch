import { z } from 'zod';
import { action, computerName, optStr, path, quote, str, strict, text } from './define.js';

const on = { computer: str };
const onComputer = (s: { computer: string }, n: Parameters<typeof computerName>[0]) =>
  text('Computer', computerName(n, s.computer));

export const COMPUTER_ACTIONS = {
  'computer.folders': action({
    area: 'computers',
    title: "Change a computer's project folders",
    subject: strict({ ...on, folder: str, op: z.enum(['add', 'remove']) }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Change', s.op === 'add' ? 'Add a folder' : 'Remove a folder'),
      ...path('Folder', s.folder),
    ],
  }),
  'computer.files': action({
    area: 'computers',
    title: 'Reach files on a computer',
    subject: strict({
      ...on,
      op: z.enum(['read', 'write', 'delete']),
      path: str,
      content: optStr,
    }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Does', { read: 'Reads', write: 'Writes', delete: 'Deletes' }[s.op]),
      ...path('File', s.path),
      ...quote('Content', s.content),
    ],
  }),
  'computer.components': action({
    area: 'computers',
    title: 'Change what is installed on a computer',
    subject: strict({ ...on, component: str, op: z.enum(['install', 'remove']) }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Change', s.op === 'install' ? 'Install' : 'Remove'),
      ...text('Component', s.component),
    ],
  }),
  'computer.update': action({
    area: 'computers',
    title: 'Update a computer to the newest Patch',
    subject: strict({ ...on, force: z.boolean().optional() }),
    details: (s, n) => [...onComputer(s, n), ...text('Forced', s.force ? 'Yes' : undefined)],
  }),
  'computer.stop': action({
    area: 'computers',
    title: 'Stop Patch on a computer',
    subject: strict(on),
    details: onComputer,
  }),
  'computer.remove': action({
    area: 'computers',
    title: 'Remove a computer from the account',
    subject: strict(on),
    details: onComputer,
  }),
  'computer.rename': action({
    area: 'computers',
    title: 'Rename a computer',
    subject: strict({ ...on, name: str }),
    details: (s, n) => [...onComputer(s, n), ...text('New name', s.name)],
  }),
  'computer.mcp': action({
    area: 'computers',
    title: "Change a computer's Claude MCP servers",
    subject: strict({
      ...on,
      server: str,
      op: z.enum(['save', 'remove']),
      folder: optStr,
      /** The settings file it is written to. */
      file: optStr,
      command: optStr,
      environment: optStr,
    }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Change', s.op === 'save' ? 'Add or change a server' : 'Remove a server'),
      ...text('Server', s.server),
      ...path('Folder', s.folder),
      ...path('File', s.file),
      ...quote('Runs', s.command),
      ...quote('Environment', s.environment),
    ],
  }),
  'computer.mcp-call': action({
    area: 'computers',
    title: 'Run a tool from an MCP server on a computer',
    subject: strict({ ...on, server: str, tool: str, arguments: optStr }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Server', s.server),
      ...text('Tool', s.tool),
      ...quote('Arguments', s.arguments),
    ],
  }),
  'computer.screen': action({
    area: 'computers',
    title: "Control a computer's screen",
    // `patch`: what it operates is Patch itself, where cards are answered and settings changed.
    // `off`: with every computer's Screen control off, approvals no longer need the device check.
    subject: strict({
      ...on,
      change: str,
      patch: z.literal(true).optional(),
      off: z.literal(true).optional(),
    }),
    everyTime: (s) => s.patch === true || s.off === true,
    details: (s, n) => [
      ...onComputer(s, n),
      ...text('Action', s.patch ? `In the Patch app: ${s.change}` : s.change),
    ],
  }),
  'computer.browser-site': action({
    area: 'computers',
    lasts: true,
    title: "Use a computer's signed-in browser on a site",
    subject: strict({ ...on, site: str, turn: str }),
    details: (s, n) => [...onComputer(s, n), ...quote('Site', s.site)],
  }),
  'computer.browser': action({
    area: 'computers',
    title: "Use the sign-ins in a computer's browser",
    subject: strict({
      ...on,
      op: z.enum(['get', 'save', 'set', 'load', 'clear']),
      sites: z.union([z.literal('all'), z.array(str)]),
      names: optStr,
      file: optStr,
    }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text(
        'Does',
        {
          get: 'Gives them to the agent',
          save: 'Saves them to a file',
          set: 'Changes them',
          load: 'Changes them to what a file holds',
          clear: 'Clears them',
        }[s.op],
      ),
      ...(s.sites === 'all'
        ? text('Sites', 'Every site in the browser')
        : quote('Sites', s.sites.join('\n') || 'None')),
      ...quote('Names', s.names),
      ...path('File', s.file),
    ],
  }),
  'computer.session-history': action({
    area: 'computers',
    title: "Clear a computer's stored session history",
    subject: strict({ ...on, scope: z.enum(['archived', 'archived-and-errored', 'all-idle']) }),
    details: (s, n) => [
      ...onComputer(s, n),
      ...text(
        'Clears',
        {
          archived: "Archived chats' session history",
          'archived-and-errored': "Archived and errored chats' session history",
          'all-idle': "Session history of every chat that isn't running",
        }[s.scope],
      ),
    ],
  }),
  'computer.diagnostics': action({
    area: 'computers',
    title: 'Run diagnostics on a computer',
    subject: strict({ computer: optStr, what: str }),
    details: (s, n) => [
      ...text('Computer', s.computer === undefined ? undefined : computerName(n, s.computer)),
      ...text('Does', s.what),
    ],
  }),
  'computer.clean': action({
    area: 'computers',
    title: "Remove lost chats from a computer's records",
    subject: strict(on),
    details: onComputer,
  }),
} as const;
