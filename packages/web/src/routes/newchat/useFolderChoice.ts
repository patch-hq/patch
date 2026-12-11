import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { folderLabels, isJunkFolder, isReservedSpecialThread } from '@patch/wire';
import { api } from '../../api/rest.js';
import { loadLastNewChat } from '../../lib/lastNewChat';
import { useChatStore } from '../../stores/chatStore.js';
import { useDraftStore } from '../../stores/draftStore.js';
import { defaultHostId, usePresenceStore } from '../../stores/presenceStore.js';

// How many projects the Project row offers as chips (spec/14 §8): the head of
// the picker's own list, in its fixed order, so the row never reshuffles.
const QUICK_FOLDER_COUNT = 4;

interface FolderChoiceInput {
  draftId: string;
  /** The folder the tab's ref asks to start in; it wins over the most recently used one. */
  folderParam: string | null;
}

/**
 * Where the new chat will run: its host and folder, and the lists the pickers
 * offer. A folder is a path on ONE host's disk, so the pair moves together.
 */
export function useFolderChoice({ draftId, folderParam }: FolderChoiceInput) {
  const updateDraft = useDraftStore((s) => s.update);
  const draftFolder = useDraftStore((s) => s.drafts[draftId]?.folder) ?? '';
  const draftHostId = useDraftStore((s) => s.drafts[draftId]?.hostId);
  const chats = useChatStore((s) => s.chats);
  const [lastNewChat] = useState(loadLastNewChat);

  // The chats this screen is allowed to infer a PROJECT from — every folder it
  // offers (the MRU default, the pop-up's recents, the quick toggles) is
  // derived from exactly this list, so the three can't disagree about what
  // counts as a project. Same two exclusions the host's registry applies
  // (spec/04 § Folders): reserved special threads by chatId, then `isJunkFolder`
  // on the path. Patch's own `.patch/threads/*` working dirs are bookkeeping,
  // not somewhere the user ever meant to start a chat. Configured project roots
  // are NOT filtered here — they are user designations and join the list later.
  const projectChats = useMemo(
    () =>
      Object.values(chats).filter(
        (c) =>
          c.folder && c.hostId && !isReservedSpecialThread(c.chatId) && !isJunkFolder(c.folder),
      ),
    [chats],
  );

  // Folder defaults to the most-recently-used (host, folder) PAIR (spec/14 §8).
  // Paths are scoped to their host (spec/04 § Spawn: "the same string on two
  // hosts means two different directories"), so the folder and the hostId
  // must move together — pairing one host's path with another host's id is how
  // a spawn ends up running somewhere the user never chose.
  // The last NEW chat's pair wins outright and never moves. Only before any
  // new chat has been made from this browser (nothing recorded yet) does the
  // newest project chat seed it.
  const newestProjectPair = useMemo(() => {
    let best: { folder: string; hostId: string; at: number } | null = null;
    for (const c of projectChats) {
      if (!best || c.lastUpdated > best.at)
        best = { folder: c.folder, hostId: c.hostId, at: c.lastUpdated };
    }
    return best;
  }, [projectChats]);
  const mruPair = lastNewChat ?? newestProjectPair;
  const mruFolder = mruPair?.folder ?? '';

  // Recent folders seen across existing chats, each carrying the host it lives
  // on (used as secondary picker options).
  //
  // Seeded from the server's folder roster first, because the store's chats
  // exclude archived ones on cold start: without this a folder whose chats are
  // all archived resolved to NO host, so clicking its Recent projects row
  // landed here with a folder it could not spawn in. Live rows are applied
  // after and win, since they carry any host change made this session.
  const folderRoster = useChatStore((s) => s.folderRoster);
  const recentFolderHosts = useMemo(() => {
    const byFolder = new Map<string, string>();
    for (const entry of folderRoster) {
      if (
        entry.folder &&
        entry.hostId &&
        !isJunkFolder(entry.folder) &&
        !byFolder.has(entry.folder)
      )
        byFolder.set(entry.folder, entry.hostId);
    }
    for (const c of projectChats) {
      byFolder.set(c.folder, c.hostId);
    }
    return byFolder;
  }, [projectChats, folderRoster]);
  // The same recents, per host. A path means one directory on one host, so
  // the picker only ever offers the chosen host's own folders.
  const recentFoldersByHost = useMemo(() => {
    const byHost = new Map<string, Set<string>>();
    const add = (hostId: string, f: string): void => {
      const set = byHost.get(hostId) ?? new Set<string>();
      set.add(f);
      byHost.set(hostId, set);
    };
    for (const entry of folderRoster) {
      if (entry.folder && entry.hostId && !isJunkFolder(entry.folder))
        add(entry.hostId, entry.folder);
    }
    for (const c of projectChats) add(c.hostId, c.folder);
    return byHost;
  }, [projectChats, folderRoster]);
  // The hosts a chat can start on, the default one first (spec/14 §8).
  const presenceHosts = usePresenceStore((s) => s.hosts);
  const accountDefaultHostId = defaultHostId(presenceHosts);
  const hosts = useMemo(
    () =>
      Object.values(presenceHosts).sort((a, b) => {
        if (a.hostId === accountDefaultHostId) return -1;
        if (b.hostId === accountDefaultHostId) return 1;
        return (a.host?.hostName ?? a.hostId).localeCompare(b.host?.hostName ?? b.hostId);
      }),
    [presenceHosts, accountDefaultHostId],
  );

  // The host whose filesystem the picker browses and whose folder the chat is
  // spawned into. It is never this surface's own host (spec/04 § Browsing).
  //
  // Choosing a host is its own decision, taken before the folder: a folder
  // picked afterwards is one of THAT host's, and the pair is what the spawn
  // sends as `hostId` + `folder` (spec/14 §8). A restored draft comes back on
  // the host it was typed against; otherwise the most recent chat's host.
  const [chosenHostId, setChosenHostId] = useState<string | null>(
    draftHostId ??
      (folderParam ? recentFolderHosts.get(folderParam) : undefined) ??
      mruPair?.hostId ??
      null,
  );
  // An offline host is never the selected one, whatever a draft or the last
  // chat remembered: it reads as unavailable, so the choice falls to the live
  // default, or to nothing at all and the user picks (spawn then asks).
  const chosenHostOffline = chosenHostId !== null && presenceHosts[chosenHostId]?.online === false;
  const candidateHostId = (chosenHostOffline ? null : chosenHostId) ?? accountDefaultHostId;
  const pickerHostId =
    candidateHostId !== null && presenceHosts[candidateHostId]?.online === false
      ? null
      : candidateHostId;
  useEffect(() => {
    updateDraft(draftId, { hostId: pickerHostId ?? undefined });
  }, [pickerHostId, draftId, updateDraft]);
  // Configured project folders (Settings → Project folders) — offered first in
  // the picker (spec/04 § Folders). Cached with the same settings query key.
  // They predate per-host folders and name the default host's paths.
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: () => api.settings() });
  const configuredFolders = settings?.projectFolders ?? [];
  // Picker option list for the chosen host: configured first, then that
  // host's own registered roots, then its recents (de-duped).
  const optionsForHost = useCallback(
    (hostId: string): string[] => {
      const recent = Array.from(recentFoldersByHost.get(hostId) ?? []).sort();
      const out: string[] = [];
      for (const f of [
        ...(hostId === accountDefaultHostId ? configuredFolders : []),
        ...(presenceHosts[hostId]?.folders?.roots ?? []),
        ...recent,
      ]) {
        if (f && !out.includes(f)) out.push(f);
      }
      return out;
    },
    [configuredFolders, recentFoldersByHost, accountDefaultHostId, presenceHosts],
  );
  const folderOptions = useMemo(
    () => (pickerHostId === null ? [] : optionsForHost(pickerHostId)),
    [pickerHostId, optionsForHost],
  );

  // Disambiguating labels for the option rows: just the folder NAME, growing a
  // parent segment ONLY when two options share a basename (todo "recent should
  // just show folder name, extra only if needed for disambiguation"). The full
  // path stays on each row's `title` tooltip. Positionally aligned to
  // `folderOptions`.
  const folderOptionLabels = useMemo(() => folderLabels(folderOptions), [folderOptions]);

  // The projects offered as chips in the Project row (spec/14 §8): the head of
  // the picker's own list, in the picker's own order — configured project
  // roots first, then the host's recent folders. The order is FIXED. It
  // used to follow chat recency, which reshuffled the row whenever an agent or
  // a job touched a chat in the background (Tom: "things jump around depending
  // on what's happening in the background"). They are drawn from the SAME
  // options the pop-up lists — a shortcut into it, never a second source — so
  // a project can't be offered here that the pop-up disowns.
  const quickFolders = useMemo(
    () => folderOptions.filter((f) => f !== '').slice(0, QUICK_FOLDER_COUNT),
    [folderOptions],
  );
  const [folder, setFolder] = useState(draftFolder || folderParam || mruFolder);
  // The host the folder above belongs to. A folder is a path on ONE host's
  // disk, so it is only ever sent to that host. The selected host can move
  // out from under it (the remembered host went offline and the choice fell
  // to the live default), and then the folder is another machine's: it is
  // dropped rather than sent to a host where it does not exist.
  const [folderHostId, setFolderHostId] = useState<string | null>(chosenHostId);
  // `null` = no host recorded for it (a bare `?folder=` naming no known host),
  // which belongs to whichever host is selected.
  const folderOnOtherHost =
    folder !== '' &&
    pickerHostId !== null &&
    folderHostId !== null &&
    folderHostId !== pickerHostId;
  const userEditedFolder = useRef(
    (folderParam !== null && folderParam !== '') || draftFolder !== '',
  );
  // The folder belongs to a host other than the one selected: clear it. Marked
  // as the user's own so the MRU seeding below does not put it straight back.
  useEffect(() => {
    if (!folderOnOtherHost) return;
    userEditedFolder.current = true;
    setFolder('');
  }, [folderOnOtherHost]);
  const appliedFolderParam = useRef(folderParam);
  useEffect(() => {
    if (folderParam === appliedFolderParam.current) return;
    appliedFolderParam.current = folderParam;
    if (!folderParam) return;
    userEditedFolder.current = true;
    setFolder(folderParam);
    const hostId = recentFolderHosts.get(folderParam);
    setFolderHostId(hostId ?? pickerHostId);
    if (hostId) setChosenHostId(hostId);
  }, [folderParam, recentFolderHosts]);
  // The roster may hydrate after first render (WS replay), so the MRU folder
  // can resolve a tick late. Seed it once, until the user types their own.
  useEffect(() => {
    if (!userEditedFolder.current && !folder && mruPair) {
      setFolder(mruPair.folder);
      setFolderHostId(mruPair.hostId);
      setChosenHostId(mruPair.hostId);
    }
  }, [mruPair, folder]);
  // Persist the chosen folder into the active draft (survives navigation +
  // reload).
  useEffect(() => {
    updateDraft(draftId, { folder });
  }, [folder, draftId, updateDraft]);

  // A first chat on a host with no projects yet: suggest the host user's home
  // folder as a labelled one-tap choice. Suggested only, never preselected.
  const suggestHome = pickerHostId !== null && folder === '';
  const { data: homeBrowse } = useQuery({
    queryKey: ['folders-home', pickerHostId],
    queryFn: () => api.browseFolders(pickerHostId as string),
    enabled: suggestHome,
  });
  const homeFolder = suggestHome ? (homeBrowse?.dir ?? null) : null;

  /** Take `path` on `hostId` as the chat's folder: the user's own choice, which seeding never overwrites. */
  function adoptFolder(path: string, hostId: string | null): void {
    userEditedFolder.current = true;
    setFolder(path);
    setFolderHostId(hostId);
    setChosenHostId(hostId);
  }

  /** The folder field was typed into: it names a path on the host already picked. */
  function typeFolder(path: string): void {
    userEditedFolder.current = true;
    setFolder(path);
    setFolderHostId(pickerHostId);
  }

  // Choosing the host. Its folders are not the last host's, so the folder
  // becomes the first one in this host's list.
  function chooseMachine(hostId: string): void {
    if (hostId === pickerHostId) return;
    userEditedFolder.current = true;
    setChosenHostId(hostId);
    setFolderHostId(hostId);
    setFolder(optionsForHost(hostId)[0] ?? '');
  }

  return {
    hosts,
    pickerHostId,
    folder,
    folderOptions,
    folderOptionLabels,
    quickFolders,
    folderOnOtherHost,
    homeFolder,
    adoptFolder,
    typeFolder,
    chooseMachine,
  };
}

export type FolderChoice = ReturnType<typeof useFolderChoice>;
