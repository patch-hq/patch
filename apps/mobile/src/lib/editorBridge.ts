// Connects one open file's state (packages/client `useFilesStore`) to the editor page, with no React in it.
//
// The page owns the text while the file is open. The store wants it through a synchronous reader, which a
// WebView cannot answer, so the bridge keeps `mirror`: the last text the page sent. The page sends it after
// each typing pause, ahead of the store's autosave, and the bridge re-arms the autosave each time it
// arrives; a leave with text the page has not sent yet asks for it first (`flush`).
//
// Disk text reaches the page only when there is no unsaved text, and only when it is not text the bridge
// already has: an echo of the user's own save changes nothing. A disk change under unsaved text becomes the
// change baseline instead, until the user's next edit settles it (the store does that in `edit`).

import type { PageCommand, PageMessage } from './editorPage';

/** How long a leave waits for the page to hand over its latest text. */
export const FLUSH_TIMEOUT_MS = 1500;

export interface BridgeFile {
  content: string | null;
  dirty: boolean;
  /** Unsaved text a closed editor left in the store: the page opens on it, not on `content`. */
  draft?: string | null;
  conflict: { content: string } | null;
}

export interface BridgeOptions {
  path: string;
  /** Where to put the cursor on opening: a line, or text whose first line is meant. */
  at?: { line?: number; find?: string; top?: number };
  send(command: PageCommand): void;
  /** The text changed: `source` reads it. */
  edit(source: () => string): void;
  onCursor(position: { line: number; col: number }): void;
  onScroll(top: number): void;
  onChunks(count: number): void;
  onError(message: string): void;
}

export class EditorBridge {
  private ready = false;
  private opened = false;
  private mirror = '';
  private unsent = false;
  private head: string | null = null;
  private baseline: string | null = null;
  private file: BridgeFile = { content: null, dirty: false, conflict: null };
  private nextId = 1;
  private readonly waiting = new Map<number, () => void>();

  constructor(private readonly o: BridgeOptions) {}

  /** The file's text at git HEAD, the change baseline; null when it has none. */
  setHead(head: string | null): void {
    this.head = head;
    this.syncBaseline();
  }

  /** What the store now holds of the file. */
  update(file: BridgeFile): void {
    this.file = file;
    if (!this.ready || file.content === null) return;
    if (!this.opened) {
      this.opened = true;
      const doc = file.dirty && file.draft != null ? file.draft : file.content;
      this.mirror = doc;
      this.baseline = null;
      this.o.send({
        type: 'open',
        path: this.o.path,
        doc,
        baseline: null,
        readOnly: false,
        ...this.placeToOpen(doc),
      });
    } else if (!file.dirty && file.content !== this.mirror) {
      this.mirror = file.content;
      this.o.send({ type: 'set', doc: file.content });
    }
    this.syncBaseline();
  }

  message(msg: PageMessage): void {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.update(this.file);
        return;
      case 'dirty':
        this.unsent = true;
        this.o.edit(() => this.mirror);
        return;
      case 'text':
        this.mirror = msg.text;
        this.unsent = false;
        if (msg.id === 0) this.o.edit(() => this.mirror);
        // Text that arrives after a flush asked holds every change known when it asked, whichever sent it.
        for (const done of this.waiting.values()) done();
        this.waiting.clear();
        return;
      case 'cursor':
        this.o.onCursor(msg);
        return;
      case 'scroll':
        this.o.onScroll(msg.top);
        return;
      case 'chunks':
        this.o.onChunks(msg.count);
        return;
      case 'error':
        this.o.onError(msg.message);
    }
  }

  /** Bring `mirror` up to date with the page. */
  flush(): Promise<void> {
    if (!this.unsent) return Promise.resolve();
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        console.warn(
          `[files] the editor page did not answer in ${FLUSH_TIMEOUT_MS} ms; leaving with the last text it sent (${this.o.path})`,
        );
        resolve();
      }, FLUSH_TIMEOUT_MS);
      this.waiting.set(id, () => {
        clearTimeout(timer);
        resolve();
      });
      this.o.send({ type: 'text', id });
    });
  }

  /** The text the store would save now. */
  get text(): string {
    return this.mirror;
  }

  get hasUnsent(): boolean {
    return this.unsent;
  }

  private placeToOpen(text: string): { line?: number; top?: number } {
    const { line, find, top } = this.o.at ?? {};
    if (line !== undefined) return { line, ...(top !== undefined && { top }) };
    const at = find ? text.indexOf(find) : -1;
    return at < 0 ? {} : { line: text.slice(0, at).split('\n').length };
  }

  private syncBaseline(): void {
    if (!this.opened) return;
    const wanted = this.file.conflict ? this.file.conflict.content : this.head;
    if (wanted === this.baseline) return;
    this.baseline = wanted;
    this.o.send({ type: 'baseline', text: wanted });
  }
}
