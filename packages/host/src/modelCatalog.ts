// spec/02 § Model catalogue — the one place a host answers "what models do I
// offer", across every backend. Each source keeps its last good list; a read is
// answered from those and a source asked again once its list is an hour old or
// the accounts behind it changed. Only a source never read, or whose accounts
// changed, is waited for. A failed refresh keeps the last good list and is
// reported beside it.

/** How long a read of a source is served before it is asked again. */
export const MODELS_TTL_MS = 60 * 60 * 1000;
/** How long a read waits for a source it has nothing to serve for. */
export const FIRST_READ_WAIT_MS = 8000;

export interface ModelOption {
  /** SDK `options.model` value. */
  id: string;
  label: string;
}

export interface ModelSource {
  /** Unique among sources: one cache entry each. */
  key: string;
  /** The backend a chosen model runs on. */
  backend: string;
  /** Changes whenever the accounts behind the source do; the next read asks again. */
  version: string;
  /** Throws when the backend cannot say, which the catalogue reports against `backend`. */
  load(): Promise<ModelOption[]>;
}

export type ModelErrorCode = 'oauth_unavailable' | 'upstream';

export class ModelSourceError extends Error {
  constructor(
    readonly code: ModelErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ModelCatalogRead {
  models: Array<ModelOption & { backend: string }>;
  errors: Array<{ backend: string; code: ModelErrorCode; message: string }>;
  /** ISO 8601 — when the oldest list served was read. */
  fetchedAt: string;
}

interface Entry {
  models: ModelOption[];
  version: string;
  /** When the last attempt settled; undefined until one has. */
  at?: number;
  error?: ModelSourceError;
  run?: Promise<void>;
}

export interface ModelCatalogOptions {
  /** Read on every call, so a source added or removed is picked up without wiring. */
  sources: () => ModelSource[];
  now?: () => number;
  ttlMs?: number;
  waitMs?: number;
  /** After each successful read of a source. */
  onRefreshed?: () => void;
}

export class ModelCatalog {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly waitMs: number;

  constructor(private readonly o: ModelCatalogOptions) {
    this.now = o.now ?? (() => Date.now());
    this.ttlMs = o.ttlMs ?? MODELS_TTL_MS;
    this.waitMs = o.waitMs ?? FIRST_READ_WAIT_MS;
  }

  async read(): Promise<ModelCatalogRead> {
    const sources = this.o.sources();
    for (const key of this.entries.keys()) {
      if (!sources.some((s) => s.key === key)) this.entries.delete(key);
    }
    const waits: Promise<unknown>[] = [];
    for (const source of sources) {
      const entry = this.entry(source);
      const blocking = entry.at === undefined || entry.version !== source.version;
      const due = blocking || this.now() - entry.at! >= this.ttlMs;
      if (due && !entry.run) entry.run = this.refresh(source, entry);
      if (blocking && entry.run) waits.push(this.within(entry.run));
    }
    await Promise.all(waits);
    return this.snapshot(sources);
  }

  /** Every model id on offer; throws when none is, with why. */
  async ids(): Promise<ReadonlySet<string>> {
    const { models, errors } = await this.read();
    if (models.length === 0) throw new Error(errors.map((e) => e.message).join('; '));
    return new Set(models.map((m) => m.id));
  }

  private entry(source: ModelSource): Entry {
    let entry = this.entries.get(source.key);
    if (!entry) {
      entry = { models: [], version: source.version };
      this.entries.set(source.key, entry);
    }
    return entry;
  }

  private async refresh(source: ModelSource, entry: Entry): Promise<void> {
    entry.version = source.version;
    try {
      entry.models = await source.load();
      entry.error = undefined;
      this.o.onRefreshed?.();
    } catch (err) {
      entry.error =
        err instanceof ModelSourceError
          ? err
          : new ModelSourceError('upstream', (err as Error).message);
    } finally {
      entry.at = this.now();
      entry.run = undefined;
    }
  }

  private within(run: Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.waitMs);
    });
    return Promise.race([run, timeout]).finally(() => clearTimeout(timer));
  }

  private snapshot(sources: ModelSource[]): ModelCatalogRead {
    const models: ModelCatalogRead['models'] = [];
    const errors: ModelCatalogRead['errors'] = [];
    let oldest = this.now();
    for (const { key, backend } of sources) {
      const entry = this.entries.get(key)!;
      models.push(...entry.models.map((m) => ({ ...m, backend })));
      if (entry.at === undefined) {
        errors.push({ backend, code: 'upstream', message: `${key} did not answer in time` });
      } else {
        oldest = Math.min(oldest, entry.at);
        if (entry.error)
          errors.push({ backend, code: entry.error.code, message: entry.error.message });
      }
    }
    return { models, errors, fetchedAt: new Date(oldest).toISOString() };
  }
}
