// Every artifact of the account, and the templates kept from them (spec/14 § Artifacts — The library).
//
// A template is a page and its data, kept as an artifact of no chat: under `_templates/` in the
// artifacts folder, so it is served, linked and pictured as every artifact is. `<id>.template.json`
// beside it holds its name. An artifact made from one says so in `<id>.from.json`.
//
// NO FALLBACK: a malformed file throws.

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChatArtifactEvent } from '@patch/wire';
import { isArchived, readArchived } from './artifact-archive.js';
import { latestArtifacts } from './chat-routes/artifacts.js';
import { PageTrust, type PageStanding } from './page-trust.js';
import type { RecordStore } from './record-store.js';
import type { Roster } from './roster.js';

/** Where templates are kept: no chat has this id. */
export const TEMPLATES = '_templates';

const Meta = z.object({
  name: z.string(),
  /** The chat it was kept from: a chat opened on it starts in the same place. */
  chatId: z.string(),
  hostId: z.string(),
  folder: z.string(),
  /** The chat whose agent saved it. Absent when a person did, or when it is not known who did. */
  owner: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type TemplateMeta = z.infer<typeof Meta>;
export type Template = TemplateMeta & { templateId: string };

export type ArtifactRow = Pick<
  ChatArtifactEvent,
  'chatId' | 'artifactId' | 'title' | 'path' | 'updatedAt'
> & { chatName: string | null; templateId?: string };

const write = (file: string, body: string): void => {
  writeFileSync(`${file}.tmp`, body, 'utf8');
  renameSync(`${file}.tmp`, file);
};

export class ArtifactLibrary {
  /** Each chat's artifacts, read once and again after the chat's record moves. */
  private readonly byChat = new Map<string, Omit<ArtifactRow, 'chatName'>[]>();
  private readonly unsub: () => void;
  private readonly trust: PageTrust;

  constructor(
    private readonly dir: string,
    private readonly records: RecordStore,
    private readonly roster: Pick<Roster, 'get'>,
  ) {
    this.trust = new PageTrust(dir);
    this.unsub = records.onCommit((ids) => {
      for (const id of ids) this.byChat.delete(id);
    });
  }

  stop(): void {
    this.unsub();
  }

  // --- who may send by itself -------------------------------------------------

  standing(chatId: string, artifactId: string): PageStanding {
    const own = this.trust.standing(chatId, artifactId);
    if (own.why !== 'unknown') return own;
    // Nobody has answered for the page itself, so what is known of its template says why.
    const id = this.unchangedFrom(chatId, artifactId);
    return id === undefined ? own : { ...own, why: this.trust.standing(TEMPLATES, id).why };
  }

  /** The template a page is still the exact page of. */
  private unchangedFrom(chatId: string, artifactId: string): string | undefined {
    const id = this.templateOf(chatId, artifactId);
    if (id === undefined || !this.template(id)) return undefined;
    return this.trust.version(TEMPLATES, id) === this.trust.version(chatId, artifactId)
      ? id
      : undefined;
  }

  /** An agent published the page. A template's page it did not touch is only as good as the template. */
  published(chatId: string, artifactId: string): void {
    const id = this.unchangedFrom(chatId, artifactId);
    if (id !== undefined && this.trust.standing(TEMPLATES, id).why !== null) return;
    this.trust.vouch(chatId, artifactId);
  }

  /** The user's answer for this page, and for the template it is the page of. */
  setSends(chatId: string, artifactId: string, on: boolean): void {
    const id = this.unchangedFrom(chatId, artifactId);
    const pages = [[chatId, artifactId], ...(id === undefined ? [] : [[TEMPLATES, id]])];
    for (const [chat, page] of pages as [string, string][]) {
      if (on) this.trust.allow(chat, page);
      else this.trust.turnOff(chat, page);
    }
  }

  // --- artifacts -------------------------------------------------------------

  private templateOf(chatId: string, artifactId: string): string | undefined {
    const f = join(this.dir, chatId, `${artifactId}.from.json`);
    if (!existsSync(f)) return undefined;
    return z.object({ templateId: z.string() }).parse(JSON.parse(readFileSync(f, 'utf8')))
      .templateId;
  }

  madeFrom(chatId: string, artifactId: string, templateId: string): void {
    mkdirSync(join(this.dir, chatId), { recursive: true });
    write(join(this.dir, chatId, `${artifactId}.from.json`), JSON.stringify({ templateId }));
  }

  private async ofChat(chatId: string): Promise<Omit<ArtifactRow, 'chatName'>[]> {
    const held = this.byChat.get(chatId);
    if (held) return held;
    const rows = [...(await latestArtifacts(this.records, chatId)).values()]
      .filter((e) => existsSync(join(this.dir, chatId, `${e.artifactId}.html`)))
      .map(({ artifactId, title, path, updatedAt }) => ({
        chatId,
        artifactId,
        title,
        path,
        updatedAt,
      }));
    this.byChat.set(chatId, rows);
    return rows;
  }

  /** Newest first, without archived ones and those of deleted chats. */
  async artifacts(): Promise<ArtifactRow[]> {
    if (!existsSync(this.dir)) return [];
    const chats = readdirSync(this.dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== TEMPLATES)
      .map((d) => d.name);
    const lists = await Promise.all(
      chats.map(async (chatId) => {
        const rows = await this.ofChat(chatId);
        if (rows.length === 0) return [];
        const chat = await this.roster.get(chatId);
        if (!chat || chat.status === 'deleted') return [];
        const archived = readArchived(this.dir, chatId);
        return rows
          .filter((r) => !isArchived(archived, r.artifactId, r.updatedAt))
          .map((r) => ({ ...r, chatName: chat.name ?? null }));
      }),
    );
    return lists
      .flat()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((r) => {
        const templateId = this.templateOf(r.chatId, r.artifactId);
        return templateId === undefined ? r : { ...r, templateId };
      });
  }

  // --- templates -------------------------------------------------------------

  private file(id: string, kind: 'html' | 'data.json' | 'template.json'): string {
    return join(this.dir, TEMPLATES, `${id}.${kind}`);
  }

  template(id: string): Template | undefined {
    if (!/^[0-9a-f]{32}$/.test(id) || !existsSync(this.file(id, 'template.json'))) return undefined;
    const meta = Meta.parse(JSON.parse(readFileSync(this.file(id, 'template.json'), 'utf8')));
    return { templateId: id, ...meta };
  }

  templates(): Template[] {
    const dir = join(this.dir, TEMPLATES);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.template.json'))
      .map((f) => this.template(f.slice(0, -'.template.json'.length))!)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The page and data of a template, for an agent to make an artifact of or change. */
  contents(id: string): { html: string; data: unknown } {
    const data = this.file(id, 'data.json');
    return {
      html: readFileSync(this.file(id, 'html'), 'utf8'),
      data: existsSync(data)
        ? (JSON.parse(readFileSync(data, 'utf8')) as { data: unknown }).data
        : null,
    };
  }

  /** A new template, or a new version of `templateId`. */
  save(
    { chatId, hostId, folder, owner }: Pick<TemplateMeta, 'chatId' | 'hostId' | 'folder' | 'owner'>,
    t: { name: string; html: string; data: unknown; templateId?: string | undefined },
    /** The page is an agent's own work. */
    vouched: boolean,
  ): Template {
    const was = t.templateId === undefined ? undefined : this.template(t.templateId);
    if (t.templateId !== undefined && !was) throw new Error(`no template ${t.templateId}`);
    const id = was?.templateId ?? randomBytes(16).toString('hex');
    const now = Date.now();
    mkdirSync(join(this.dir, TEMPLATES), { recursive: true });
    write(this.file(id, 'html'), t.html);
    if (t.data === null) rmSync(this.file(id, 'data.json'), { force: true });
    else write(this.file(id, 'data.json'), JSON.stringify({ rev: now, data: t.data }));
    const meta: TemplateMeta = {
      name: t.name,
      chatId,
      hostId,
      folder,
      owner,
      createdAt: was?.createdAt ?? now,
      updatedAt: now,
    };
    if (vouched) this.trust.vouch(TEMPLATES, id);
    // Last: a template is listed once all of it is there.
    write(this.file(id, 'template.json'), JSON.stringify(meta));
    return { templateId: id, ...meta };
  }

  /** The page and data an artifact shows now; undefined for one that is not a page. */
  pageOf(chatId: string, artifactId: string): { html: string; data: unknown } | undefined {
    const html = join(this.dir, chatId, `${artifactId}.html`);
    if (!existsSync(html)) return undefined;
    const data = join(this.dir, chatId, `${artifactId}.data.json`);
    return {
      html: readFileSync(html, 'utf8'),
      data: existsSync(data)
        ? (JSON.parse(readFileSync(data, 'utf8')) as { data: unknown }).data
        : null,
    };
  }

  /** Artifacts made from it are pages of their own and stay. */
  remove(id: string): boolean {
    if (!this.template(id)) return false;
    // The name first, so a delete cut short is not a template without a page.
    rmSync(this.file(id, 'template.json'));
    const dir = join(this.dir, TEMPLATES);
    for (const f of readdirSync(dir)) if (f.startsWith(`${id}.`)) rmSync(join(dir, f));
    return true;
  }

  /** Changes whenever the page, its data or what it saved does. */
  drawnAt(chatId: string, artifactId: string): number {
    const at = ['html', 'data.json'].map((k) => {
      const f = join(this.dir, chatId, `${artifactId}.${k}`);
      return existsSync(f) ? statSync(f).mtimeMs : 0;
    });
    return Math.floor(Math.max(...at));
  }
}
