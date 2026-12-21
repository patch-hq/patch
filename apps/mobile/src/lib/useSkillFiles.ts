// The skills a chat's folder can see, and what tapping a `/skill` chip does with
// one (spec/15 § Skill chips). Shared by the sent message's chips and the
// composer's, so both open the same file the same way.
//
// One `GET /api/skills` per host + folder is shared by every chip on screen:
// a transcript can name the same skill in dozens of messages, and each one
// asking the host separately would be dozens of round trips for one answer.
// The answer is kept for a minute, so a skill added on the host shows up
// without restarting the app; a caller that is about to offer the list (the
// composer's `/` menu) asks for `fresh` and replaces the kept answer, unless
// the host is already being asked. A refresh that fails keeps the list already
// loaded and reports the error alongside it.

import React from 'react';
import { useRouter } from 'expo-router';
import { useChatStore } from '@patch/client';
import { api } from '../api/rest';
import { editRoute } from './hostFiles';
import { resolveSkillEditTarget } from './skillEditTarget';

export interface SkillFiles {
  names: ReadonlySet<string>;
  /** Absolute host-side file per skill name; absent from an older host. */
  paths: Record<string, string> | undefined;
  descriptions: Record<string, string>;
}

type Entry = { at: number; pending: boolean; promise: Promise<SkillFiles> };

const FRESH_MS = 60_000;
const cache = new Map<string, Entry>();

/** Test hook: forget every cached answer. */
export function resetSkillFilesCache(): void {
  cache.clear();
}

function load(hostId: string, folder: string, now: number, fresh: boolean): Promise<SkillFiles> {
  const key = `${hostId}\n${folder}`;
  const hit = cache.get(key);
  if (hit && (hit.pending || (!fresh && now - hit.at < FRESH_MS))) return hit.promise;
  const promise = api.skills(folder, hostId).then((r) => ({
    names: new Set(r.skills ?? []),
    paths: r.paths,
    descriptions: r.descriptions ?? {},
  }));
  const entry: Entry = { at: now, pending: true, promise };
  // A failed lookup is not kept: the next chip to ask tries again.
  promise.then(
    () => {
      entry.pending = false;
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  cache.set(key, entry);
  return promise;
}

/**
 * The skills visible from `folder` on `hostId`, or the error the host gave.
 * Each time `fresh` turns true the host is asked again, whatever is kept.
 */
export function useSkillFiles(
  hostId: string,
  folder: string,
  fresh = false,
): { files: SkillFiles | undefined; error: string | null } {
  const key = `${hostId}\n${folder}`;
  const [state, setState] = React.useState<{
    key: string;
    files: SkillFiles | undefined;
    error: string | null;
  }>({ key, files: undefined, error: null });
  React.useEffect(() => {
    if (hostId.trim() === '' || folder.trim() === '') return;
    let live = true;
    load(hostId, folder, Date.now(), fresh).then(
      (files) => {
        if (live) setState({ key, files, error: null });
      },
      (e: unknown) => {
        if (!live) return;
        const error = e instanceof Error ? e.message : String(e);
        setState((prev) => ({ key, files: prev.key === key ? prev.files : undefined, error }));
      },
    );
    return () => {
      live = false;
    };
  }, [hostId, folder, fresh, key]);
  return state.key === key ? state : { files: undefined, error: null };
}

/** The skills visible from a chat's folder. */
export function useChatSkillFiles(chatId: string): {
  files: SkillFiles | undefined;
  error: string | null;
  hostId: string;
} {
  const folder = useChatStore((s) => s.chats[chatId]?.folder ?? '');
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  return { ...useSkillFiles(hostId, folder), hostId };
}

/**
 * What tapping a chip for `name` does: `open` puts the skill's SKILL.md in the
 * host file editor; where that can't happen `reason` says why, and the chip
 * shows it rather than doing nothing. Both are null while the lookup runs.
 */
export function useOpenSkill(
  chatId: string,
  name: string,
): { open: (() => void) | null; reason: string | null; description: string | undefined } {
  const router = useRouter();
  const { files, error, hostId } = useChatSkillFiles(chatId);
  if (error !== null)
    return { open: null, reason: `couldn't look up skill: ${error}`, description: undefined };
  if (files === undefined) return { open: null, reason: null, description: undefined };
  const target = resolveSkillEditTarget({ skill: name, paths: files.paths, hostId });
  const description = files.descriptions[name];
  if (target === null || 'reason' in target)
    return { open: null, reason: target?.reason ?? null, description };
  return {
    open: () => router.push(editRoute(target.hostId, target.path)),
    reason: null,
    description,
  };
}
