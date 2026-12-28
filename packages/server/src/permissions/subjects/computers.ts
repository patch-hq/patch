import { field, need, textField, wordsOf, type Subject } from '../stance.js';

export const changeFolders =
  (op: 'add' | 'remove'): Subject =>
  ({ body }) =>
    need('computer.folders', { computer: textField(body, 'hostId'), folder: folderOf(body), op });

const folderOf = (body: unknown): string | undefined =>
  textField(body, 'path') ?? textField(body, 'folder');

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
    need('computer.components', {
      computer: textField(body, 'hostId'),
      component: textField(body, 'componentId'),
      op,
    });

export const updateComputer: Subject = ({ body }) =>
  need('computer.update', {
    computer: textField(body, 'hostId'),
    force: field(body, 'force') === true,
  });

export const renameComputer: Subject = ({ body }) =>
  need('computer.rename', {
    computer: textField(body, 'hostId'),
    name: textField(body, 'hostName'),
  });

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

export const writeFile: Subject = ({ params, body }) =>
  need('computer.files', {
    computer: params['hostId'],
    op: 'write',
    path: textField(body, 'path'),
    content: textField(body, 'content') ?? textField(body, 'dataBase64'),
  });

export const deleteFile: Subject = ({ params, body }) =>
  need('computer.files', {
    computer: params['hostId'],
    op: 'delete',
    path: textField(body, 'path'),
  });

export const renameFile: Subject = ({ params, body }) =>
  need('computer.files', {
    computer: params['hostId'],
    op: 'write',
    path: textField(body, 'path'),
    content: `Renamed to ${textField(body, 'to') ?? ''}`,
  });

export const callMcpTool: Subject = ({ params, body }) =>
  need('computer.mcp-call', {
    computer: params['hostId'],
    server: textField(body, 'server'),
    tool: textField(body, 'tool'),
    arguments: wordsOf(field(body, 'arguments')),
  });

export const changeScreen =
  (change: string): Subject =>
  ({ params, body }) =>
    need('computer.screen', {
      computer: params['hostId'],
      change: [change, wordsOf(body)].filter(Boolean).join(': '),
    });

export const diagnoseDevice: Subject = ({ params, body }, look) =>
  need('computer.diagnostics', {
    what: [`Device ${look.device(params['id']!) ?? params['id']}`, wordsOf(body)]
      .filter(Boolean)
      .join(': '),
  });
