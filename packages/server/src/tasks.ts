// Server-owned TASKS (spec/04 § Tasks, spec/03 § Tasks).
//
// Areas, the tasks inside them, and which chat is filed under which task.
// Account-wide and owned here, not by any host, so a chat stays in its task
// whatever host it runs on and whether that host is awake.
//
// Persisted as `<dataDir>/tasks.json`, written atomically (temp + rename).
// This is the user's own data and cannot be re-derived, so an unreadable file
// is never silently read as empty: it is moved aside, logged as an error, and
// reported to every surface through `loadError`. `dataDir` is optional (a bare
// test): in memory only then.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';
import type { TaskArea, TaskItem, TaskOp, TasksStateEvent } from '@patch/wire';

interface StoredTask extends TaskItem {
  /** Set when ticked off. A done task is kept on disk and never sent to surfaces. */
  doneAt?: number;
}

interface TasksFile {
  version: 1;
  areas: TaskArea[];
  tasks: StoredTask[];
}

export class TaskOpError extends Error {}

export class TaskStore {
  private readonly path: string | null;
  private readonly logger: Pick<Logger, 'warn' | 'error'> | undefined;
  private readonly nowMs: () => number;
  private data: TasksFile;
  private loadError: string | undefined;
  private readonly handlers = new Set<() => void>();

  constructor(opts: {
    dataDir?: string;
    logger?: Pick<Logger, 'warn' | 'error'>;
    nowMs?: () => number;
  }) {
    this.path = opts.dataDir ? join(opts.dataDir, 'tasks.json') : null;
    this.logger = opts.logger;
    this.nowMs = opts.nowMs ?? ((): number => Date.now());
    this.data = this.load();
  }

  private load(): TasksFile {
    const empty: TasksFile = { version: 1, areas: [], tasks: [] };
    if (!this.path || !existsSync(this.path)) return empty;
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<TasksFile>;
      if (
        typeof raw !== 'object' ||
        raw === null ||
        !Array.isArray(raw.areas) ||
        !Array.isArray(raw.tasks)
      ) {
        throw new Error('not a tasks file');
      }
      for (const a of raw.areas) {
        if (typeof a?.id !== 'string' || typeof a?.name !== 'string') throw new Error('bad area');
      }
      for (const t of raw.tasks) {
        if (
          typeof t?.id !== 'string' ||
          typeof t?.areaId !== 'string' ||
          typeof t?.name !== 'string' ||
          !Array.isArray(t?.chatIds)
        ) {
          throw new Error('bad task');
        }
      }
      return { version: 1, areas: raw.areas, tasks: raw.tasks };
    } catch (err) {
      const aside = `${this.path}.corrupt-${this.nowMs()}`;
      try {
        renameSync(this.path, aside);
      } catch (moveErr) {
        this.logger?.error(
          { path: this.path, err: (moveErr as Error).message },
          'tasks: could not move the unreadable file aside',
        );
      }
      this.loadError = `tasks.json could not be read (${(err as Error).message}); kept as ${aside}`;
      this.logger?.error(
        { path: this.path, aside, err: (err as Error).message },
        'tasks: unreadable file',
      );
      return empty;
    }
  }

  private persist(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmp, this.path);
  }

  /** The open list, as every surface draws it. */
  state(): TasksStateEvent {
    const areaIds = new Set(this.data.areas.map((a) => a.id));
    return {
      type: 'tasks.state',
      areas: this.data.areas.map((a) => ({ id: a.id, name: a.name })),
      tasks: this.data.tasks
        .filter((t) => t.doneAt === undefined && areaIds.has(t.areaId))
        .map((t) => ({ id: t.id, areaId: t.areaId, name: t.name, chatIds: [...t.chatIds] })),
      ...(this.loadError ? { loadError: this.loadError } : {}),
    };
  }

  /** The open task a chat is filed under, if any. */
  taskOf(chatId: string): string | null {
    const t = this.data.tasks.find((x) => x.doneAt === undefined && x.chatIds.includes(chatId));
    return t ? t.id : null;
  }

  private openTask(id: string): StoredTask {
    const t = this.data.tasks.find((x) => x.id === id && x.doneAt === undefined);
    if (!t) throw new TaskOpError(`no open task ${id}`);
    return t;
  }

  private area(id: string): TaskArea {
    const a = this.data.areas.find((x) => x.id === id);
    if (!a) throw new TaskOpError(`no area ${id}`);
    return a;
  }

  private unassign(chatId: string): void {
    for (const t of this.data.tasks) {
      if (t.doneAt === undefined && t.chatIds.includes(chatId)) {
        t.chatIds = t.chatIds.filter((c) => c !== chatId);
      }
    }
  }

  /**
   * Apply one change. Throws `TaskOpError` (and changes nothing) for an op
   * naming something that does not exist or reusing an id. Returns the chat
   * ids a `task.complete` asks the caller to archive.
   */
  apply(op: TaskOp): { archive: string[] } {
    if (this.loadError !== undefined) {
      throw new TaskOpError('tasks are unavailable: the tasks file could not be read');
    }
    const before = JSON.stringify(this.data);
    let archive: string[] = [];
    try {
      archive = this.mutate(op);
      if (JSON.stringify(this.data) !== before) this.persist();
    } catch (err) {
      // Nothing is half-applied: a refused op or a failed write leaves memory as it was on disk.
      this.data = JSON.parse(before) as TasksFile;
      throw err;
    }
    if (JSON.stringify(this.data) !== before) this.emit();
    return { archive };
  }

  private mutate(op: TaskOp): string[] {
    let archive: string[] = [];
    switch (op.kind) {
      case 'area.create':
        if (this.data.areas.some((a) => a.id === op.id))
          throw new TaskOpError(`area ${op.id} exists`);
        this.data.areas.push({ id: op.id, name: op.name.trim() });
        break;
      case 'area.rename':
        this.area(op.id).name = op.name.trim();
        break;
      case 'area.delete':
        this.area(op.id);
        this.data.areas = this.data.areas.filter((a) => a.id !== op.id);
        this.data.tasks = this.data.tasks.filter(
          (t) => t.areaId !== op.id || t.doneAt !== undefined,
        );
        break;
      case 'task.create':
        this.area(op.areaId);
        if (this.data.tasks.some((t) => t.id === op.id))
          throw new TaskOpError(`task ${op.id} exists`);
        this.data.tasks.push({ id: op.id, areaId: op.areaId, name: op.name.trim(), chatIds: [] });
        break;
      case 'task.rename':
        this.openTask(op.id).name = op.name.trim();
        break;
      case 'task.move': {
        this.area(op.areaId);
        const t = this.openTask(op.id);
        // Moving to another area puts it at the end there, as a new task would be.
        this.data.tasks = this.data.tasks.filter((x) => x !== t);
        t.areaId = op.areaId;
        this.data.tasks.push(t);
        break;
      }
      case 'task.place': {
        this.area(op.areaId);
        const t = this.openTask(op.id);
        if (op.beforeId === op.id) break;
        const rest = this.data.tasks.filter((x) => x !== t);
        let at = rest.length;
        if (op.beforeId !== null) {
          at = rest.findIndex((x) => x.id === op.beforeId && x.doneAt === undefined);
          if (at === -1) throw new TaskOpError(`no open task ${op.beforeId}`);
          if (rest[at]!.areaId !== op.areaId) {
            throw new TaskOpError(`task ${op.beforeId} is not in area ${op.areaId}`);
          }
        }
        t.areaId = op.areaId;
        rest.splice(at, 0, t);
        this.data.tasks = rest;
        break;
      }
      case 'area.place': {
        const a = this.area(op.id);
        if (op.beforeId === op.id) break;
        const rest = this.data.areas.filter((x) => x !== a);
        let at = rest.length;
        if (op.beforeId !== null) {
          at = rest.findIndex((x) => x.id === op.beforeId);
          if (at === -1) throw new TaskOpError(`no area ${op.beforeId}`);
        }
        rest.splice(at, 0, a);
        this.data.areas = rest;
        break;
      }
      case 'task.delete':
        this.openTask(op.id);
        this.data.tasks = this.data.tasks.filter((t) => t.id !== op.id);
        break;
      case 'task.complete': {
        // Already ticked off (another surface got there first) or gone: nothing to do.
        const t = this.data.tasks.find((x) => x.id === op.id && x.doneAt === undefined);
        if (!t) break;
        t.doneAt = this.nowMs();
        archive = [...t.chatIds];
        break;
      }
      case 'chat.assign':
        if (op.taskId !== null) this.openTask(op.taskId);
        this.unassign(op.chatId);
        if (op.taskId !== null) this.openTask(op.taskId).chatIds.push(op.chatId);
        break;
    }
    return archive;
  }

  private emit(): void {
    for (const h of this.handlers) {
      try {
        h();
      } catch (err) {
        this.logger?.warn({ err: (err as Error).message }, 'tasks: change handler threw');
      }
    }
  }

  onChange(handler: () => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
}
