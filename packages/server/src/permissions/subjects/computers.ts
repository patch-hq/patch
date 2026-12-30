import { field, need, textField, timeOf, use, wordsOf, type Subject } from '../stance.js';

export const changeFolders =
  (op: 'add' | 'remove'): Subject =>
  ({ body }) =>
    need(
      'computer.folders',
      { computer: textField(body, 'hostId'), folder: textField(body, 'path'), op },
      { shows: ['hostId', 'path'] },
    );

/** The new-chat picker lists and makes folders by what they really are, as the file routes do. */
const pickFolder =
  (op: 'read' | 'write'): Subject =>
  async ({ query, hostId: from }, look) => {
    const computer = String(query['hostId'] ?? '');
    const dir = textField(query, 'dir');
    if (dir === undefined) {
      const path = op === 'read' ? 'Its project folders' : undefined;
      return need('computer.files', { computer, op, path }, { showsQuery: ['hostId'] });
    }
    const at = await look.file({ from, hostId: computer, op: 'list', path: dir });
    if ('refusal' in at) return at;
    return {
      ...need('computer.files', { computer, op, path: at.path }, { showsQuery: ['hostId', 'dir'] }),
      query: { ...query, dir: at.path },
    };
  };
export const createFolder = pickFolder('write');
export const browseFolder = pickFolder('read');

export const changeComponents =
  (op: 'install' | 'remove'): Subject =>
  ({ body }) =>
    need(
      'computer.components',
      { computer: textField(body, 'hostId'), component: textField(body, 'componentId'), op },
      { shows: ['hostId', 'componentId'] },
    );

export const updateComputer: Subject = ({ body }) =>
  need(
    'computer.update',
    { computer: textField(body, 'hostId'), force: field(body, 'force') === true },
    { shows: ['hostId', 'force'] },
  );

export const renameComputer: Subject = ({ body }) =>
  need(
    'computer.rename',
    { computer: textField(body, 'hostId'), name: textField(body, 'hostName') },
    { shows: ['hostId', 'hostName'] },
  );

export const removeComputer: Subject = ({ params }) =>
  need('computer.remove', { computer: params['hostId'] });

export const readFileLists =
  (what: string): Subject =>
  ({ params }) =>
    need('computer.files', { computer: params['hostId'], op: 'read', path: what });

export const readFile =
  (op: 'list' | 'read' | 'raw' | 'head' | 'status'): Subject =>
  async ({ params, query, hostId: from }, look) => {
    const computer = params['hostId']!;
    const at = await look.file({ from, hostId: computer, op, path: textField(query, 'path') });
    if ('refusal' in at) return at;
    return {
      ...need('computer.files', { computer, op: 'read', path: at.path }, { showsQuery: ['path'] }),
      query: { ...query, path: at.path },
    };
  };

/** A change to what the body names, judged and made by what that really is. `content` is what the card says of it. */
const changeFile =
  (
    op: 'write' | 'create' | 'mkdir' | 'delete' | 'rename',
    content: (body: unknown, to?: string) => unknown,
    more: readonly string[] = [],
  ): Subject =>
  async ({ params, body, hostId: from }, look) => {
    const computer = params['hostId']!;
    const [path, to] = [textField(body, 'path'), textField(body, 'to')];
    const at = await look.file({ from, hostId: computer, op, path, to });
    if ('refusal' in at) return at;
    return {
      ...need(
        'computer.files',
        {
          computer,
          op: op === 'delete' ? 'delete' : 'write',
          path: at.path,
          content: content(body, at.to),
        },
        { shows: ['path', ...more] },
      ),
      body: { ...(body as object), ...at },
    };
  };
/** `baseVersion` can only stop the write, when the file is no longer the one that was read. */
export const writeFile = changeFile(
  'write',
  (body) => {
    const content = field(body, 'content');
    return content === '' ? '(empty: everything in the file is removed)' : content;
  },
  ['content', 'baseVersion'],
);
export const createFile = changeFile('create', () => '(a new, empty file)');
export const makeFolder = changeFile('mkdir', () => '(a new folder)');
export const deleteFile = changeFile('delete', () => undefined);
export const renameFile = changeFile('rename', (_body, to) => `Renamed to ${to}`, ['to']);

/** The tool runs for the chat the request names, so another chat's id is left for the card to show as sent. */
export const callMcpTool: Subject = ({ params, body, chatId }) =>
  need(
    'computer.mcp-call',
    {
      computer: params['hostId'],
      server: textField(body, 'server'),
      tool: textField(body, 'tool'),
      arguments: wordsOf(field(body, 'arguments')),
    },
    {
      shows: [
        'op',
        'server',
        'tool',
        'arguments',
        ...(field(body, 'chatId') === chatId ? ['chatId'] : []),
      ],
    },
  );

export const changeScreen =
  (change: string): Subject =>
  ({ params, body }) =>
    need(
      'computer.screen',
      {
        computer: params['hostId'],
        change: [change, wordsOf(body)].filter(Boolean).join(': '),
        ...(field(body, 'mode') === 'disabled' ? { off: true } : {}),
      },
      { shows: 'all' },
    );

export const diagnoseDevice: Subject = ({ params, body }, look) =>
  need(
    'computer.diagnostics',
    {
      what: [`Device ${look.device(params['id']!) ?? params['id']}`, wordsOf(body)]
        .filter(Boolean)
        .join(': '),
    },
    { shows: 'all' },
  );

export const readsLogOf = (hostId: string) =>
  use('computer.diagnostics', { computer: hostId, what: 'Reads its log' });

/** An agent's own computer keeps its log in a file an ordinary turn can read anyway. */
export const readLog: Subject = ({ params, hostId }) => ({
  uses: [readsLogOf(params['hostId']!)],
  freeInOrdinary: params['hostId'] === hostId,
});

/** The log one row of a problem report names (`source`: `host:<id>` or `device:<id>`), over its last `hours`. */
export const readReportLog: Subject = ({ body, hostId }, look) => {
  const [, kind, id] = /^(host|device):(.+)$/.exec(textField(body, 'source') ?? '') ?? [];
  const hours = field(body, 'hours');
  const over = typeof hours === 'number' ? ` over the last ${hours} hours` : undefined;
  return {
    ...need(
      'computer.diagnostics',
      kind === 'host'
        ? { computer: id, what: over && `Reads its log${over}` }
        : { what: id && over && `Reads the log of the device ${look.device(id) ?? id}${over}` },
      { shows: ['source', 'hours', 'salt'] },
    ),
    freeInOrdinary: kind === 'host' && id === hostId,
  };
};

export const readDeviceLog: Subject = ({ body }) => {
  const device = textField(body, 'device');
  const since = timeOf(field(body, 'sinceMs'));
  return need(
    'computer.diagnostics',
    { what: device && since && `Reads the log of the device ${device} since ${since}` },
    { shows: ['device', 'sinceMs'] },
  );
};

/** Clearing the provider's stored session data for the chats a scope names, on one computer. */
export const clearSessionHistory: Subject = ({ params, body }) =>
  need(
    'computer.session-history',
    { computer: params['hostId'], scope: textField(body, 'scope') },
    { shows: ['scope'] },
  );
