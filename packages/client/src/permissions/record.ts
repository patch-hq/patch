// What the chat keeps when a request is settled (spec/14 § Main chat panel): one record where it was asked, drawn as a
// decision's. A late answer's Permission line is inside it, not a second row.

import { useCallback, useEffect, useState } from 'react';
import type { Level, SettingGroup } from '@patch/wire/access';
import { isSettingGroup } from '@patch/wire/access';
import { api } from '../rest/endpoints/index.js';
import { reportSettingsRefusal } from '../stores/settingsWrite.js';
import type { ChatEventEntry } from '../chat/types.js';

export const RECORD_KIND = 'Permission';

const WORDS = {
  once: 'Allowed once',
  denied: 'Denied',
  notRun: 'Not run',
  stopped: 'You stopped the agent',
  ended: 'The agent ended',
} as const;

export interface RequestRecord {
  kind: typeof RECORD_KIND;
  title: string;
  /** How it ended; the app adds the time (`at`) after it. */
  outcome: string;
  at?: number;
  /** The person's reason on a deny, or why nothing ran. */
  note?: string;
  /**
   * `change` opens Agent access (or the job's page, for `job`); `undo` takes the level off the chat and is only offered
   * while the chat still has it (`inForce`).
   */
  action?: { kind: 'change' | 'undo'; level: Level; group: SettingGroup };
  /** What the agent was sent, for a request answered after its call had gone. */
  sent?: string;
}

/** A settled request, or undefined while it waits. `inForce`: the groups the chat has a level for now. */
export function requestRecord(
  e: ChatEventEntry,
  inForce: readonly SettingGroup[] = [],
): RequestRecord | undefined {
  if (e.permissionResolved === undefined) return undefined;
  const title = e.permissionAccess?.title ?? e.permissionSensitive?.title ?? e.tool ?? '';
  const base = {
    kind: RECORD_KIND,
    title,
    ...(e.permissionAt === undefined ? {} : { at: e.permissionAt }),
    ...(e.permissionLine ? { sent: e.permissionLine.body } : {}),
  } as const;
  if (e.permissionEnded === 'withdrawn' || e.permissionCancelled) {
    return {
      ...base,
      outcome: WORDS.notRun,
      note: e.permissionCause === 'ended' ? WORDS.ended : WORDS.stopped,
    };
  }
  if (e.permissionResolved === 'deny') {
    return {
      ...base,
      outcome: WORDS.denied,
      ...(e.permissionReason ? { note: e.permissionReason } : {}),
    };
  }
  const { permissionLevel: level } = e;
  const group = e.permissionAccess?.group;
  const line = e.permissionLine;
  const ran = line && line.ran === 'no' && line.outcome === 'allowed' ? line.reason : undefined;
  const done = level && e.permissionLevels?.find((l) => l.level === level)?.done;
  const action =
    level && group && isSettingGroup(group) && (level !== 'chat' || inForce.includes(group))
      ? { kind: level === 'chat' ? ('undo' as const) : ('change' as const), level, group }
      : undefined;
  return {
    ...base,
    outcome: done || WORDS.once,
    ...(ran ? { note: ran } : {}),
    ...(action ? { action } : {}),
  };
}

/** The groups a chat has a level for now, read from the server. Reads again when `changed` does. */
export function useChatLevels(
  chatId: string,
  changed: unknown,
): { inForce: readonly SettingGroup[]; undo(group: SettingGroup): Promise<void> } {
  const [inForce, setInForce] = useState<readonly SettingGroup[]>([]);
  useEffect(() => {
    let live = true;
    api.chatLevels(chatId).then(
      ({ groups }) => live && setInForce(groups),
      (e: unknown) => live && reportSettingsRefusal('Levels', e),
    );
    return () => {
      live = false;
    };
  }, [chatId, changed]);
  const undo = useCallback(
    async (group: SettingGroup): Promise<void> => {
      try {
        await api.undoChatLevel(chatId, group);
        setInForce((held) => held.filter((g) => g !== group));
      } catch (e) {
        reportSettingsRefusal('Undo', e);
      }
    },
    [chatId],
  );
  return { inForce, undo };
}
