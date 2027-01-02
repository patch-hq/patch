import { existsSync, readFileSync } from 'node:fs';
import type { Logger } from 'pino';
import { z } from 'zod';
import { SettingGroup } from '@patch/wire/access';
import { writeAtomic } from '../shared-settings/store.js';

/** `restricted`: given in a turn outside content started, so it counts in those too. */
const Given = z.object({ group: SettingGroup, restricted: z.boolean() }).strict();
type Given = z.infer<typeof Given>;
/** A group alone is one given before the kind of turn was kept. */
const Stored = z.record(
  z
    .array(z.union([Given, SettingGroup.transform((group) => ({ group, restricted: false }))]))
    .nonempty(),
);

/** The groups a person let a chat act in without asking, chat by chat. A file that cannot be read allows nothing. */
export class Levels {
  private byChat: ReadonlyMap<string, readonly Given[]> = new Map();

  constructor(
    private readonly path: string,
    logger: Pick<Logger, 'error'>,
  ) {
    if (!existsSync(path)) return;
    try {
      this.byChat = new Map(Object.entries(Stored.parse(JSON.parse(readFileSync(path, 'utf8')))));
    } catch (err) {
      logger.error({ err, path }, 'what chats were allowed could not be read: none is allowed');
    }
  }

  /** `restricted`: outside content started the turn that asks. */
  has(chatId: string, group: SettingGroup, restricted: boolean): boolean {
    return this.of(chatId).some((g) => g.group === group && (!restricted || g.restricted));
  }

  give(chatId: string, group: SettingGroup, restricted: boolean): void {
    if (this.has(chatId, group, restricted)) return;
    this.set(chatId, [...this.without(chatId, group), { group, restricted }]);
  }

  /** False when the chat was not allowed it. */
  take(chatId: string, group: SettingGroup): boolean {
    if (!this.has(chatId, group, false)) return false;
    this.set(chatId, this.without(chatId, group));
    return true;
  }

  forget(chatId: string): void {
    if (this.byChat.has(chatId)) this.set(chatId, []);
  }

  list(): { chatId: string; groups: readonly SettingGroup[] }[] {
    return [...this.byChat.keys()].map((chatId) => ({ chatId, groups: this.groupsOf(chatId) }));
  }

  groupsOf(chatId: string): readonly SettingGroup[] {
    return this.of(chatId).map((g) => g.group);
  }

  private of(chatId: string): readonly Given[] {
    return this.byChat.get(chatId) ?? [];
  }

  private without(chatId: string, group: SettingGroup): Given[] {
    return this.of(chatId).filter((g) => g.group !== group);
  }

  /** On disk before it is true here, so a level taken away cannot come back with a restart. */
  private set(chatId: string, groups: readonly Given[]): void {
    const next = new Map(this.byChat);
    if (groups.length === 0) next.delete(chatId);
    else next.set(chatId, groups);
    writeAtomic(this.path, JSON.stringify(Object.fromEntries(next)), 0o600);
    this.byChat = next;
  }
}
