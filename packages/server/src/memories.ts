// The account's memories (spec/01 § Memories): every file Claude Code has written
// as a memory, kept once, whichever host or project it came from.
//
// `memories.jsonl` is append-only, one line per change holding the entry whole;
// the newest line for an id is the entry. A removed memory stays as a line with
// `deleted`, so a host that was away learns of it. Opening the file keeps one
// line per id. `seq` counts every change and is the cursor a host syncs from.

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  memoryScope,
  parseMemoryFile,
  splitMemoryFile,
  withMemoryBody,
  type MemoryChange,
  type MemoryDetail,
  type MemoryList,
  type MemorySummary,
} from '@patch/wire';

interface StoredMemory extends MemoryChange {
  seq: number;
  name: string;
  description: string;
  memoryType: string;
  updatedAt: number;
}

export interface MemoryFilter {
  scope?: string;
  type?: string;
  q?: string;
  offset: number;
  limit: number;
}

/** Where a put came from, so that host can take the id (and the name, if it was taken). */
export interface MemoryOrigin {
  hostId: string;
  project: string;
}

const slot = (scope: string, file: string): string => `${scope}\0${file}`;

/** `name.md` → `name-2.md`, `name-3.md`, … until `free` accepts one. */
function freeFileName(file: string, free: (candidate: string) => boolean): string {
  const stem = file.replace(/\.md$/, '');
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}.md`;
    if (free(candidate)) return candidate;
  }
}

export class MemoryStore {
  private readonly byId = new Map<string, StoredMemory>();
  private readonly live = new Map<string, string>();
  private counter = 0;

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    if (!existsSync(this.path)) return;
    const lines = readFileSync(this.path, 'utf8')
      .split('\n')
      .filter((l) => l !== '');
    for (const line of lines) this.take(JSON.parse(line) as StoredMemory);
    if (lines.length > this.byId.size) this.compact();
  }

  /** The position after the last change. */
  get seq(): number {
    return this.counter;
  }

  /** Everything that changed after `since`, oldest change first; a scope narrows it to that scope's. */
  changesSince(since: number, scope?: string): MemoryChange[] {
    const out: StoredMemory[] = [];
    for (const m of this.byId.values()) {
      if (m.seq > since && (scope === undefined || m.scope === scope)) out.push(m);
    }
    return out.sort((a, b) => a.seq - b.seq).map(toChange);
  }

  get(id: string): MemoryDetail | undefined {
    const m = this.byId.get(id);
    if (!m || m.deleted) return undefined;
    return { ...summary(m), body: splitMemoryFile(m.text).body };
  }

  list(filter: MemoryFilter): MemoryList {
    const q = filter.q?.toLowerCase();
    const scopes = new Map<string, number>();
    const matching: StoredMemory[] = [];
    for (const m of this.byId.values()) {
      if (m.deleted) continue;
      scopes.set(m.scope, (scopes.get(m.scope) ?? 0) + 1);
      if (filter.scope !== undefined && m.scope !== filter.scope) continue;
      if (filter.type !== undefined && m.memoryType !== filter.type) continue;
      if (q !== undefined && !m.text.toLowerCase().includes(q) && !m.file.toLowerCase().includes(q))
        continue;
      matching.push(m);
    }
    matching.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    return {
      entries: matching.slice(filter.offset, filter.offset + filter.limit).map(summary),
      total: matching.length,
      scopes: [...scopes].map(([scope, count]) => ({ scope, count })).sort(byScope),
    };
  }

  /**
   * A file a host found in `origin.project`. With the id of a memory it was
   * synced as, it replaces that memory's text; without one it is new, kept
   * under another name when the name is taken by a different text. Returns the
   * entries the host should hear about (a no-change still names its id).
   */
  put(origin: MemoryOrigin, item: { id?: string; file: string; text: string }): MemoryChange[] {
    const scope = memoryScope(parseMemoryFile(item.text).memoryType, origin.project);
    const from = { hostId: origin.hostId, project: origin.project, file: item.file };
    const known = item.id === undefined ? undefined : this.byId.get(item.id);
    const out: MemoryChange[] = [];
    if (known && !known.deleted) {
      if (known.scope === scope && known.file === item.file) {
        if (known.text !== item.text) this.write(known, { text: item.text });
        return [{ ...toChange(known), from }];
      }
      out.push(this.remove(known));
    }
    const taken = this.live.get(slot(scope, item.file));
    const sameText = taken !== undefined && this.byId.get(taken)!.text === item.text;
    if (sameText) return [...out, { ...toChange(this.byId.get(taken)!), from }];
    const file =
      taken === undefined
        ? item.file
        : freeFileName(item.file, (f) => !this.live.has(slot(scope, f)));
    const created = this.write(
      {
        id: randomUUID(),
        scope,
        file,
        rev: 0,
        seq: 0,
        text: '',
        name: '',
        description: '',
        memoryType: '',
        updatedAt: 0,
      },
      { text: item.text },
    );
    return [...out, { ...toChange(created), from }];
  }

  /** The user's edit of a memory's text; its frontmatter stays. */
  edit(id: string, body: string): MemoryChange | undefined {
    const m = this.byId.get(id);
    if (!m || m.deleted) return undefined;
    const text = withMemoryBody(m.text, body);
    if (text !== m.text) this.write(m, { text });
    return toChange(m);
  }

  /** Removes a memory; returns the tombstone, or undefined when there was none to remove. */
  delete(id: string): MemoryChange | undefined {
    const m = this.byId.get(id);
    return m && !m.deleted ? this.remove(m) : undefined;
  }

  private remove(m: StoredMemory): MemoryChange {
    this.live.delete(slot(m.scope, m.file));
    this.write(m, { text: '', deleted: true });
    return toChange(m);
  }

  private write(m: StoredMemory, change: { text: string; deleted?: true }): StoredMemory {
    if (change.deleted === undefined) {
      const fields = parseMemoryFile(change.text);
      m.name = fields.name;
      m.description = fields.description;
      m.memoryType = fields.memoryType;
      this.live.set(slot(m.scope, m.file), m.id);
    } else m.deleted = true;
    m.text = change.text;
    m.rev += 1;
    m.seq = ++this.counter;
    m.updatedAt = this.now();
    this.byId.set(m.id, m);
    appendFileSync(this.path, `${JSON.stringify(m)}\n`, 'utf8');
    return m;
  }

  private take(m: StoredMemory): void {
    this.byId.set(m.id, m);
    if (!m.deleted) this.live.set(slot(m.scope, m.file), m.id);
    this.counter = Math.max(this.counter, m.seq);
  }

  private compact(): void {
    const tmp = `${this.path}.tmp`;
    const lines = [...this.byId.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((m) => JSON.stringify(m));
    writeFileSync(tmp, lines.length > 0 ? `${lines.join('\n')}\n` : '', 'utf8');
    renameSync(tmp, this.path);
  }
}

const byScope = (a: { scope: string }, b: { scope: string }): number =>
  a.scope.localeCompare(b.scope);

function toChange(m: StoredMemory): MemoryChange {
  return {
    id: m.id,
    scope: m.scope,
    file: m.file,
    text: m.text,
    rev: m.rev,
    ...(m.deleted ? { deleted: true as const } : {}),
  };
}

function summary(m: StoredMemory): MemorySummary {
  return {
    id: m.id,
    scope: m.scope,
    file: m.file,
    name: m.name,
    description: m.description,
    memoryType: m.memoryType,
    updatedAt: m.updatedAt,
  };
}
