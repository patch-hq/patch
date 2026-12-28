import { field, need, orEmpty, textField, timeOf, use, wordsOf, type Subject } from '../stance.js';

export const changeFolders =
  (op: 'add' | 'remove'): Subject =>
  ({ body }) =>
    need(
      'computer.folders',
      { computer: textField(body, 'hostId'), folder: textField(body, 'path'), op },
      { shows: ['hostId', 'path'] },
    );

export const createFolder: Subject = ({ query }) =>
  need('computer.files', { computer: query['hostId'], op: 'write', path: query['dir'] });

export const browseFolder: Subject = ({ query }) =>
  need('computer.files', {
    computer: query['hostId'],
    op: 'read',
    path: query['dir'] || 'Its project folders',
  });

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

export const readFiles =
  (what?: string): Subject =>
  ({ params, query }) =>
    need('computer.files', {
      computer: params['hostId'],
      op: 'read',
      path: what ?? (query['path'] || 'Its home folder'),
    });

/** `baseVersion` can only stop the write, when the file is no longer the one that was read. */
export const writeFile: Subject = ({ params, body }) => {
  const content = field(body, 'content');
  return need(
    'computer.files',
    {
      computer: params['hostId'],
      op: 'write',
      path: textField(body, 'path'),
      content: content === '' ? '(empty: everything in the file is removed)' : content,
    },
    { shows: ['path', 'content', 'baseVersion'] },
  );
};

const changePath =
  (op: 'write' | 'delete', content?: string): Subject =>
  ({ params, body }) =>
    need(
      'computer.files',
      { computer: params['hostId'], op, path: textField(body, 'path'), content },
      { shows: ['path'] },
    );
export const createFile = changePath('write', '(a new, empty file)');
export const makeFolder = changePath('write', '(a new folder)');
export const deleteFile = changePath('delete');

export const renameFile: Subject = ({ params, body }) =>
  need(
    'computer.files',
    {
      computer: params['hostId'],
      op: 'write',
      path: textField(body, 'path'),
      content: `Renamed to ${orEmpty(textField(body, 'to') ?? '')}`,
    },
    { shows: ['path', 'to'] },
  );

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

/** An agent's own computer keeps its log in a file the agent can read anyway. */
export const readLog: Subject = ({ params, hostId }) =>
  params['hostId'] === hostId ? 'open' : { uses: [readsLogOf(params['hostId']!)] };

export const readDeviceLog: Subject = ({ body }) => {
  const device = textField(body, 'device');
  const since = timeOf(field(body, 'sinceMs'));
  return need(
    'computer.diagnostics',
    { what: device && since && `Reads the log of the device ${device} since ${since}` },
    { shows: ['device', 'sinceMs'] },
  );
};
