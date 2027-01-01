import { field, need, textField, timeOf, use, wordsOf, type Subject } from '../stance.js';

export const changeFolders =
  (op: 'add' | 'remove'): Subject =>
  ({ body }) =>
    need('computer.change', {
      computer: textField(body, 'hostId'),
      change: op === 'add' ? 'Add a folder' : 'Remove a folder',
      folder: textField(body, 'path'),
    });

/** The new-chat picker lists and makes folders by what they really are, as the file routes do. */
const pickFolder =
  (request: 'file.read' | 'file.write'): Subject =>
  async ({ query, hostId: from }, look) => {
    const computer = String(query['hostId'] ?? '');
    const dir = textField(query, 'dir');
    if (dir === undefined) return need(request, { computer, path: 'Its project folders' });
    const at = await look.file({ from, hostId: computer, op: 'list', path: dir });
    if ('refusal' in at) return at;
    return { ...need(request, { computer, path: at.path }), query: { ...query, dir: at.path } };
  };
export const createFolder = pickFolder('file.write');
export const browseFolder = pickFolder('file.read');

export const changeComponents =
  (op: 'install' | 'remove'): Subject =>
  ({ body }) =>
    need('computer.change', {
      computer: textField(body, 'hostId'),
      change: `${op === 'install' ? 'Install' : 'Remove'} the component ${textField(body, 'componentId') ?? 'it names'}`,
    });

export const updateComputer: Subject = ({ body }) =>
  need('computer.update', {
    computer: textField(body, 'hostId'),
    force: field(body, 'force') === true,
  });

export const renameComputer: Subject = ({ body }) =>
  need('computer.change', {
    computer: textField(body, 'hostId'),
    change: `Rename it to ${textField(body, 'hostName') ?? 'the name it gives'}`,
  });

export const removeComputer: Subject = ({ params }) =>
  need('computer.remove', { computer: params['hostId'] });

export const readFileLists =
  (what: string): Subject =>
  ({ params }) =>
    need('file.read', { computer: params['hostId'], path: what });

export const readFile =
  (op: 'list' | 'read' | 'raw' | 'head' | 'status'): Subject =>
  async ({ params, query, hostId: from }, look) => {
    const computer = params['hostId']!;
    const at = await look.file({ from, hostId: computer, op, path: textField(query, 'path') });
    if ('refusal' in at) return at;
    return {
      ...need('file.read', { computer, path: at.path }),
      query: { ...query, path: at.path },
    };
  };

/** A change to what the body names, judged and made by what that really is. `content` is what the card says of it. */
const changeFile =
  (
    op: 'write' | 'create' | 'mkdir' | 'delete' | 'rename',
    content: (body: unknown, to?: string) => string | undefined,
  ): Subject =>
  async ({ params, body, hostId: from }, look) => {
    const computer = params['hostId']!;
    const [path, to] = [textField(body, 'path'), textField(body, 'to')];
    const at = await look.file({ from, hostId: computer, op, path, to });
    if ('refusal' in at) return at;
    return {
      ...need(op === 'delete' ? 'file.delete' : 'file.write', {
        computer,
        path: at.path,
        content: content(body, at.to),
      }),
      body: { ...(body as object), ...at },
    };
  };
/** `baseVersion` can only stop the write, when the file is no longer the one that was read. */
export const writeFile = changeFile('write', (body) => {
  const content = field(body, 'content');
  return content === '' ? '(empty: everything in the file is removed)' : String(content);
});
export const createFile = changeFile('create', () => '(a new, empty file)');
export const makeFolder = changeFile('mkdir', () => '(a new folder)');
export const deleteFile = changeFile('delete', () => undefined);
export const renameFile = changeFile('rename', (_body, to) => `Renamed to ${to}`);

/** The tool runs for the chat the request names, so another chat's id is left for the card to show as sent. */
export const callMcpTool: Subject = ({ params, body }) =>
  need('computer.tool', {
    computer: params['hostId'],
    server: textField(body, 'server'),
    tool: textField(body, 'tool'),
    arguments: wordsOf(field(body, 'arguments')),
  });

/** Stopping the agent that uses a screen, or opening where its permission is given. */
export const changeScreen =
  (change: string): Subject =>
  ({ params }) =>
    need('computer.change', { computer: params['hostId'], change });

/** Any write to what agents may do with a computer's screen is a change of agent access. */
export const changeScreenMode: Subject = ({ params, body }) =>
  need('access.change', {
    setting: `Screen control on ${params['hostId']}`,
    to: textField(body, 'mode') ?? 'another mode',
  });

export const diagnoseDevice: Subject = ({ params, body }, look) =>
  need('computers.see', {
    what: [`Device ${look.device(params['id']!) ?? params['id']}`, wordsOf(body)]
      .filter(Boolean)
      .join(': '),
  });

export const readsLogOf = (hostId: string) =>
  use('computers.see', { computer: hostId, what: 'Reads its log' });

/** An agent's own computer keeps its log in a file an ordinary turn can read anyway. */
export const readLog: Subject = ({ params, hostId }) => ({
  uses: [readsLogOf(params['hostId']!)],
  freeInOrdinary: params['hostId'] === hostId,
});

/** The log one row of a problem report names (`source`: `host:<id>` or `device:<id>`), over its last `hours`. */
export const readReportLog: Subject = ({ body, hostId }, look) => {
  const [, kind, id] = /^(host|device):(.+)$/.exec(textField(body, 'source') ?? '') ?? [];
  const hours = field(body, 'hours');
  const over = typeof hours === 'number' ? ` over the last ${hours} hours` : '';
  return {
    uses: [
      use('computers.see', {
        ...(kind === 'host' ? { computer: id } : {}),
        what:
          kind === 'host'
            ? `Reads its log${over}`
            : `Reads the log of the device ${(id && (look.device(id) ?? id)) || 'it names'}${over}`,
      }),
    ],
    freeInOrdinary: kind === 'host' && id === hostId,
  };
};

export const readDeviceLog: Subject = ({ body }) => {
  const since = timeOf(field(body, 'sinceMs'));
  return need('computers.see', {
    what: [
      `Reads the log of the device ${textField(body, 'device') ?? 'it names'}`,
      since && `since ${since}`,
    ]
      .filter(Boolean)
      .join(' '),
  });
};

/** Clearing the provider's stored session data for the chats a scope names, on one computer. */
export const clearSessionHistory: Subject = ({ params, body }) =>
  need('history.clear', { computer: params['hostId'], scope: textField(body, 'scope') });
