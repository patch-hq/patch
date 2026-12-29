# Tabs → workspaces: design plan

Scope: `packages/web` desktop layout layer, on top of `docs/plans/tabs-rework.md` and PR #2020 (sidebar lights one row via `focusedChatId`). Mobile unchanged. Nothing here is implemented.

## 1. The idea in one paragraph

Today a group is a bag of tabs and every ref may be open anywhere. The new model gives each _subject_ (a chat, or a page: Jobs, Pads, Triage, Settings…) one **workspace**, its set of tabs. A workspace lives app-wide and is shown by at most one group. A group is just a window onto a workspace. Click a subject: show it (focus the group already showing it, else the focused group swaps to it, parking the old workspace). Selection is one tuple (group, workspace, active tab, its page) and Back/Forward is one app-wide list of those tuples. This lets us delete the per-tab history and every placement rule except four.

## 2. Decisions the plan makes (flag any you disagree with)

1. **The subject's own tab is `tabs[0]` of its workspace and is permanent.** Closing it closes the group and discards the workspace (dirty-tab confirm as today). Other tabs close normally. This removes the "workspace for chat X with no chat tab" state.
2. **Subject kinds** (kinds with a sidebar row): chat, newChat, hostFiles, triage, inbox, waiting, pads, jobs, settings, lifecycle(section). Every other kind has a _home subject_ (`home` column in `KINDS`): file/files/terminal/browser/artifact → their chat; job/jobRuns/jobPrompt/jobSequence → jobs; pad/newPad → pads. This replaces `also=[…]` in SidebarNav.
3. **In-content links**: a link to a chat or page is a plain click (group change); a link to anything else (file, artifact, pad, job, diff) is **Add to this group**, so the page being read stays. This replaces "open to the side".
4. **New chat is a subject with one app-wide workspace** (`newChat.draft` becomes a data field, not identity). So "New group" while an empty group already exists focuses it instead of adding a second. Uniform with the "one group per subject" rule, no special case. The empty-group screen (`EmptyGroup`) becomes the new-chat tab and is deleted.
5. **New group / Open in new group** split to the right of the focused group (existing `splitGroup`). When the ref's home is already showing, it focuses that group and shows the ref there (a subject can't be shown twice).
6. **Back/Forward ignores a browser tab's own page history.** Reason: two meanings behind one button (previous selection vs previous site) is the muddle the owner wants gone, and the enabled state would flip per focused tab. The browser already has Back/Forward in its own toolbar menu (`BrowserView.tsx:648`). `NavAdapter`/`useNav` are deleted. Artifact tabs lose the same adapter.
7. **Tab drag**: reorder in a row and move between groups (the tab leaves one workspace for the other, as Add). Dragging a _tab_ onto a group edge to split is removed (a tool tab's home is already showing, so there is no coherent new group). Dragging a _sidebar row_ onto an edge stays and means Open in new group. `⌘\` is remapped to New group.
8. **The + menu** keeps "this chat's things" and "Pages" (all Add). The "Other chats" section goes: chats are subjects, picked from the sidebar or search.
9. **Plain click on a subject shows the workspace as left** (active tab included). A jump (`?seq`) or data change on an already-showing subject's tab navigates that tab, as `focusOpen` does now.
10. **Back history is not reset by swapping**: it is the thing that records swaps.
11. Triage/Run-list "open chat beside" call sites become plain Open (swap) rather than splitting every click into a new group. Easy to flip to `group` per call site.

## 3. Data model (`model/types.ts`)

```ts
interface Tab {
  id: string;
  ref: Ref;
  pendingSeq?: number;
  dirty?: boolean;
} // entries/at gone
interface Workspace {
  id: string;
  subject: Ref;
  tabs: Tab[];
  activeId: string;
} // tabs[0] = subject tab
interface Group {
  type: 'group';
  id: string;
  workspaceId: string;
} // no tabs of its own
interface Selection {
  groupId: string;
  workspaceId: string;
  tabId: string;
  ref: Ref;
}
interface Layout {
  root: Node;
  focusedGroupId: string;
  workspaces: Record<string, Workspace>;
  history: { entries: Selection[]; at: number };
}
```

Invariants (enforced by the pure ops and re-checked by decode): every group's workspace exists; no workspace is in two groups; at most one workspace per `refKey(subject)`; `activeId` is in `tabs`; every history entry resolves to a live workspace, tab and group-or-none.

**Reachability (one rule, one place, replaces any GC).** A workspace exists iff it is shown, or has deliberate content (more than its lone subject tab still on its subject), or a history entry points at it. `commit` (below) drops the rest synchronously. Memory is bounded by history cap (50) plus workspaces the user built by hand; clicking 1,000 chats leaves nothing behind. Returning to a dropped subject creates its default workspace ("first time just its own tab"). Closing discards a workspace; swapping parks it.

`KINDS` changes: add `home` per kind; remove `singleton` (dedupe by `refKey` already makes terminal/browser/pads/jobs/settings single); `newChat.id = []`, `draft` to `data`.

## 4. Pure model modules

- `model/workspace.ts` (new, ~90 lines): `homeOf(ref)`, `workspaceOf(layout, groupId)`, `workspaceFor(layout, subject)` (parked one or fresh default), `showing(layout, subject)` → group or undefined, `reveal(layout, subject)` (focus the showing group, else swap the focused group), `addTab`, `navigateTab`, `topRightGroup(root)`.
- `model/history.ts` (new, ~70 lines): `selectionOf(layout)`, `record(layout)`, `step(layout, delta)`, `forget(history, gone)` (prune entries + adjacent duplicates, replaces `tab.prune`), `retarget(history, tabId, ref)` (for draft promotion: no new entry).
- `model/place.ts` rewritten (see §6). `model/tab.ts` shrinks to `newTab`, `refKey`, `sameRef`, `setDirty`. `model/select.ts`: `focusedSubject`, `focusedChatId` (= subject if a chat, same name, so ~20 consumers are untouched), `activeTab(workspace)`, `focusedRef`. Remove `findByRef`/WeakMap index (workspace lookups scan a small map).

## 5. Store API (`stores/layoutStore.ts`)

One write path: every action builds the next layout with pure ops, then `commit(prev, next, {record})`: prune history of anything that no longer exists, apply reachability, then push a history entry if the selection tuple changed (skipped for `back`/`forward` and `promote`). This is a function call inside the action, not an effect or subscriber.

Added: `newGroup()`, `go(delta)` (Back/Forward), `promote(tabId, ref)` (replaces `lib/open.promoteTab` internals: replace the tab's ref, set `workspace.subject` if it is the subject tab, `retarget` history).
Changed: `place(plan)` (new plan ops), `navigate(tabId, ref)` (replace ref + record; `{replace}` option removed), `moveTab` (between workspaces; no edge target), `closeTabs/closeGroup/closeOthers/closeWhere` (closing `tabs[0]` or the last tab discards the workspace and removes its group; the last group becomes the new-chat workspace).
Removed: `back`, `forward` (→ `go`), history stepping with per-tab `dirty` refusal moves into `go` (refuse only when stepping would change the ref of a dirty tab).
Kept: `focusGroup`, `setActive`, `cycleTab`, `resize`, `setDirty`, `clearSeq`, `load`, `_reset`.

## 6. Placement / intent table (`place.ts` rewrite)

Intents: `open` · `add` · `group` · `window` · `drop-tab` · (sidebar-row `drop-edge` = `group` at an edge). Old `here/tab/side/tool` are gone. Let H = `homeOf(ref)`; "subject ref" means ref ≡ H.

| Intent   | Subject ref (chat, Jobs…)                                                                                                          | Other ref (file, job, pad, terminal…)                                                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| open     | `reveal(H)`: focus the group showing it, else focused group swaps to its workspace. A `seq`/data change navigates the subject tab. | `reveal(H)`, then show ref in that workspace: activate the tab already showing it, else navigate the active tab (in-page navigation, records). If the active tab is dirty, add after it instead (today's rule, kept). |
| add      | Add as a foreign tab after the active tab of the focused workspace (deduped by `refKey`; existing tab is activated).               | Same. This is also the tool button/chord path (`toggleRef` closes it when it is the active tab) and the in-content link path.                                                                                         |
| group    | If H shown: focus it and apply Open's second column. Else new group right of the focused one, showing H's workspace.               | Same.                                                                                                                                                                                                                 |
| window   | New window, layout unchanged.                                                                                                      | Same.                                                                                                                                                                                                                 |
| drop-tab | Insert at index in the target row's workspace (Add at a position).                                                                 | Same.                                                                                                                                                                                                                 |

Boot/URL, notifications and `ViewPositionSync` use `open`. `parseUrl`+`openPath` unchanged. `openLink`: chat or page → `open`, else `add`. Call sites to remap (all in the grep, ~17): `SidebarChatRow`, `ManagerRow`, `SearchHitRow`, `PadPane`, `ViewPositionSync`, `FilesPage` (`side`→`add`), `PadCard`/`JobBar` (`side`→`add`), `TriagePage`/`RunsCard`/`duplicateChat` (see decision 11), `AgentsPopover`/`browserLayout`/`NewChatRoute` (`tool`→`add`), `LinkFileCard` (`tab`→`add`), `leaveChats`.

Right-click menu on anything openable (`useOpenable`/`openItems`): **Open · Add to this group · Open in new group · Open in new window**. ⌘/Ctrl-click stays window; middle-click becomes Add.

## 7. History model

One list of `Selection` with a cursor. Recorded on any change of (focused group, its workspace, active tab, active tab's ref): group click, swap, tab switch, in-page navigation (Jobs → job, Settings page, a Pad from Pads), tab close that moves selection. A new record drops the forward part and collapses adjacent duplicates; cap 50.

`go(±1)`: take the entry; if its workspace is shown anywhere, focus that group, else swap the entry's group (or the focused group if it was closed) to the workspace; then activate the entry's tab and set that tab's ref to the entry's ref. This is the same `reveal` as a click, so Back "switches group and restores the previous subject with its tabs" without new logic. Disabled when no entry. A missing tab/workspace is a thrown error (pruning missed it), not a silent skip.

Pruning: closing tabs, discarding a workspace, archiving/deleting (`closeWhere`) call `forget` in `commit`, so Back never lands on something gone. Persisted with the layout (§8).

Back/Forward buttons: one component `NavButtons`, rendered in `SidebarBrandRow` next to the bell when the full sidebar shows; when the sidebar is collapsed or is the mini rail it renders in the existing fixed top-left slot of the pane area (what `TopBar` does today). Rendered in exactly one place at a time. `⌘←/⌘→` bound once in the AppShell chord table (not inside the button component), keeping today's text-field/terminal exemption.

## 8. Persistence and migration (v3 → v4)

Key `patch.layout.v4`: `{ v: 4, root (groups carry workspaceId), focusedGroupId, workspaces[], history }`. Workspaces are written as they stand (commit already dropped unreachable ones). Decode checks the §3 invariants and throws `LayoutCorruptError` (reset + one error toast, as today). v3 and v2 payloads are left in place.

Load order: v4 → v3 → v2. Both legacy readers produce one intermediate `LegacyLayout` (groups of `{tabs:{id,ref}[], activeId}`; a v3 tab's ref is `entries[at]`, validated with `isRef`), then one `fromLegacy`:

- **Subject choice**: for each group in reading order, the home of its active tab; if an earlier group already owns that subject, the home of its next tab in order that is free.
- **No free subject** (two groups on the same chat): its tabs merge into the owning workspace (deduped by `refKey`) and the group is removed. Nothing is lost except a duplicate box; logged with `console.info`, covered by a test.
- Empty group → the new-chat workspace if free, else dropped.
- Subject tab: if the chosen subject's own tab is among the tabs it moves to `tabs[0]`; otherwise a subject tab is created as tabs[0] and the old active tab stays active (nothing is lost, one extra tab appears for a chat whose chat tab was closed).
- Focus: the old focused group's new group. Tab ids kept; per-tab Back entries are **not** carried (the global history starts empty). That is the one deliberate loss; say it in the release note.

Tests use real payloads: capture `patch.layout.v3` and v2 from the owner's dev instance (via Playwright `localStorage` read) into `__tests__/fixtures/`, scrubbed of paths, plus synthetic cases for each branch above. Round-trip decode(encode(x)) property test on top.

## 9. Sidebar and selection selectors

`focusedSubject(layout)` is the only selection fact. `focusedChatId` = subject chat id or null (dictation, voice, shortcuts, `ws.chat.focus_change`, document title, ToolsPanel, BatchPanel keep working unchanged). `SidebarChatRow`, `ManagerRow`, `ChatSearchResults`, `MiniSidebar` already compare `focusedChatId`: no change. `SidebarNav.NavRow` lights when `refKey(subject) === refKey(to)`: the `also` prop is deleted. Lifecycle rows light the same way (they are subject kinds).

Behaviour change to note: a Files/Terminal tab of chat X inside a Jobs workspace no longer makes X the "focused chat" (the subject decides). That is the new model's "one selection".

## 10. UI changes (files)

- `GroupView.tsx`: read the workspace; drop `EmptyGroup`, `origin`; keep the native pointerdown/focusin focus listeners. Focus marking is the tab accent only.
- `TabRow.tsx` / `TabButton.tsx` / `tabMenus.tsx`: tabs of the workspace; × on tabs[0] reads "Close group"; the `+` menu per decision 8; row ends with `NewGroupButton` when `group.id === topRightGroup(root)`; tab menu items stay (Rename, Open in new window, Close tab/others).
- `PaneTree.tsx`: remove `TopBar` mount except the collapsed-sidebar slot; `TabHosts` mounts each group's active workspace tab.
- `TopBar.tsx` → delete; `NavButtons` (new small file) used by `SidebarBrandRow.tsx` and the collapsed slot. `components/sidebar/SidebarBrandRow.tsx` gets it beside `NotificationBell`.
- `DropZones.tsx`/`useTabDrag.ts`: row drop = `drop-tab`; edge zones only for sidebar-row drags.
- `lib/useOpenable.tsx`, `lib/open.ts`, `lib/leaveChats.ts` (archive: the focused group `reveal`s the next chat, then `closeWhere` discards the archived workspace; other groups showing it close), `lib/newWindow.ts` unchanged.
- CSS (`styles/shell/layout.css`, `tabs`): `.group-view` becomes a card (1px border, 12px radius, `--bg-recessed` between groups, 8px gap on `.pane-split`); no focused outline (`.group-view-focused` removed); keep `.tab-row-focused .pane-tab.active` accent line; tab title 15px (`--text-sm`); remove `.tab-row-origin` left padding except the desktop overlay-titlebar case (traffic-light room when the sidebar is collapsed); `.nav-fixed` becomes the collapsed slot only; new `.new-group-btn`. Below 768px cards go edge to edge as in spec, New group hidden.
- Spec `spec/14-design-web.md`: rewrite Groups, Panes and tabs (+ menu, drag), Opening things, Back and Forward; mention the sidebar lights the subject.

## 11. What gets deleted

Per-tab history (`entries`, `at`, `push/replace/back/forward/prune/forStorage`, `HISTORY_CAP`, `PERSISTED_HISTORY`); `Intent` values `here/tab/side/tool`; `place.ts` `here/side/tool/focusOpen/focusSingleton`; `rightNeighbour`; `emptyGroup`'s tabs; `findByRef` and its WeakMap; `KINDS.singleton`; `NavAdapter`/`useNav` (browser, artifact); `TopBar.tsx`; `EmptyGroup`; `also` on `NavRow`; the + menu's Chats section; tab edge-drop; `.group-view-focused`, `.tab-row-origin` (except overlay-titlebar).

## 12. Tests

Unit (vitest), rewritten: `place.test.ts` (every row of §6), `tab.test.ts` (small), `layoutStore.test.ts` (commit/reachability/close/archive, `newGroup`, promote), `persist.test.ts` (v4 decode invariants, corrupt cases), `migrate.test.ts` (v2→v4, v3→v4 with real payloads, merge, empty, focus), `boot.test.ts`, `open.test.tsx`, `groupUi.test.tsx`, `topBar*.test.tsx` → `navButtons.test.tsx`, `Sidebar.pageSelection.test.tsx` (nav lights by subject), `leaveChats.test.tsx`, `tabKinds.test.tsx` (drop adapter tests).
New: `history.test.ts` (record/dedupe/forward drop/cap/forget/step across group swaps), `workspace.test.ts` (reveal, homeOf for every kind, one-group-per-subject invariant, reachability bounds with 1,000 clicks), property test: any action sequence keeps §3 invariants.
E2E (Playwright), rewrite: `tab-history.spec.ts` (global Back across swap, group switch, Jobs→job), `panes-and-tabs.spec.ts`, `tabs-final.spec.ts`, `tabs-look.spec.ts` (cards, accent-only focus, 15px titles), `tabs-drag-menus.spec.ts` (new context menu, row drag, no tab-edge split), `five-groups.spec.ts` (New group ×5, empty-group reuse), `nav-history-position.spec.ts` (brand row + collapsed slot). New: `workspaces.spec.ts` (click chat swaps and parks, click showing chat focuses other group, archive swaps and discards, reload restores, v3 payload in localStorage boots to v4).

## 13. Expected line delta

Layer today (model + layout + store + the listed components/lib): ~2,100 lines; tests ~1,300 unit + ~750 e2e for the layer.

- Deleted: ~330 (tab history, old place rows, rightNeighbour, TopBar, adapters, EmptyGroup, + menu section, edge-drop for tabs).
- Added: ~290 (workspace.ts ~90, history.ts ~70, store `commit`/newGroup/go ~50, persist v4 ~30, NavButtons/NewGroupButton ~50).
- Migration (`fromLegacy` + v3 reader): ~+70, throwaway once v3 payloads are gone.
- **Net: about -40 without migration, about +30 with it.** The layer does not grow because per-tab history and four placement rules are replaced by one history and one `reveal`. Tests grow by about 15% (history and invariants are new facts), e2e stays flat.

## 14. Risks

- **Duplicate editors**: Add lets the same file tab live in two workspaces (the old model forbade it). Check that `dirty` and editor drafts are keyed by path, not tab id; otherwise Add of a `file` ref whose home chat's workspace has it should focus that one. Verify before step 3.
- **Dirty tabs parked** by a swap: contents unmount as they do on a tab switch today; confirm editor drafts survive unmount. Discarding (close, archive) still confirms.
- **Persisted history + reachability** is the subtle part: a pruning miss throws in `go`/decode (loud by design). The property test is the guard.
- **Migration merge** can remove a group a user had; rare, logged.
- Back history resets once at upgrade.
- Muscle memory: a plain click on a page with an open tab no longer navigates the focused tab but swaps the group.
- Mobile/web narrow layout: one group, New group hidden; the swap rule is the only visible change. Confirm `narrow-layout*.spec.ts` still pass.
- `personal-check` ratchet: no new personal strings.

## 15. Implementation steps (agents, with dependencies)

1. **Model** (types, `KINDS.home`, workspace.ts, history.ts, place.ts, select.ts, tab.ts shrink) + its unit tests incl. the invariant property test. No deps.
2. **Persist + migrate** (v4 encode/decode, `fromLegacy`, v3/v2 readers, fixtures captured from a real instance, tests). Dep 1. Parallel with 3.
3. **Store** (`commit`, actions, `closeWhere`, promote) + `layoutStore.test`. Dep 1. Resolve the duplicate-editor and parked-dirty questions here first.
4. **Callers**: intent remap, `open.ts`, `useOpenable` menu, `leaveChats`, `+` menu, boot. Dep 2 and 3.
5. **Sidebar + Back/Forward**: `SidebarNav`, `NavButtons`, `SidebarBrandRow`, collapsed slot, chord, delete `TopBar`. Dep 3. Parallel with 6.
6. **Group UI**: `GroupView`, `TabRow`, `TabButton`, `PaneTree`, `TabHost`, `NewGroupButton`, drag/DropZones, CSS cards, 15px titles. Dep 3. Parallel with 5.
7. **E2E rewrite and new specs; unit UI tests**. Dep 4, 5, 6.
8. **Spec update, delete sweep (§11), `pnpm verify`**, screenshot comparison against `design/tabs-one-selection/images`. Dep 7.

## 16. Review overrides (binding, supersede §2 where they conflict)

1. **Any ref can be a subject.** A workspace's subject is any ref, not only sidebar kinds. `homeOf(subject)` is used only to decide what the sidebar lights and where Open routes a non-subject ref. This keeps split by drag: dragging a tab onto a group edge (or Open in new group on a file/terminal/job) makes a new group whose subject is that ref, its tab moved out of the old workspace. Uniqueness stays per `refKey(subject)`. Open on a ref that is a shown subject focuses that group; otherwise as §6 via its home. Decision 7's removal of tab edge-drop is withdrawn; ⌘\ stays "split the active tab into a new group" and New group is the button/menu.
2. **Each empty group is its own new-chat draft.** `newChat` keeps a per-draft id, so New group always adds a box (the owner wants up to five side by side and may lay them out before filling them). Decision 4's "focus the existing empty group" is withdrawn. A draft workspace with no content is unreachable once not shown (reachability rule) so drafts don't accumulate.
3. Risks in §14 (duplicate editors, parked dirty tabs) must be settled in step 3 by reading the editor code, with the answer written into this doc.

## 17. Steps 1–3 as built (supersedes §3–§8 where they differ)

**Risks settled by reading the editor code (§14, §16.3).**

- _Duplicate editors_: `FileEditorTab` keeps its draft in component `useState` (memory only, keyed by the mounted tab) and `dirty` is a flag on the tab id. Nothing is keyed by path, so the same file open in two workspaces is two independent editors; saving already re-reads the file and refuses on conflict (`detectSaveConflict`). Add of a file another workspace holds is therefore safe, and the layer does not special-case it.
- _Parked dirty tabs_: `TabHosts` mounts only each group's **active** tab, so today switching tabs already unmounts an editor, loses its draft and clears `dirty` (the editor's cleanup calls `setDirty(false)`). A swap that parks a workspace does exactly that, nothing new. Consequence the design relies on: a parked workspace never holds a dirty tab, so only a shown workspace's active tab can trigger the discard confirm. The confirm covers every tab a close takes with it (subject-tab close, group close, `closeWhere`).

**Shape as built.**

- Pure modules: `types`, `tab` (`newTab`, `newWorkspace`, `refKey`, `sameRef`, `setDirty`), `tree` (group tree only), `select`, `history`, `workspace` (`homeOf`, `reveal`, `show`, `addTab`, `navigateTab`, `emptyLayout`, `topRightGroup`), `place` (returns the next `Layout`, no `Plan`), `close` (`closeTabs/closeGroup/closeOthers/closeWhere/moveTab`), `commit` (`commit`, `go`), `invariants` (`violation`).
- `place(layout, ref, intent, seq)` returns a `Layout`; `window` returns it unchanged and the caller opens the window. The store action is `place(ref, intent, seq?)` and calls `commit` itself, so callers no longer pair `place()` with `store.place(plan)`.
- Intents: `open | add | group | window | drop-tab | drop-edge` (§16.1: `group` and `drop-edge` make a group whose subject is the ref; a shown subject is focused instead). `open` of a ref that is itself some workspace's subject reveals that workspace; otherwise via `homeOf`.
- Subject tab: `tabs[0]` stays for the workspace's life and never moves (`moveTab` throws; inserts clamp to index ≥ 1). Its _ref_ may navigate within its home (Jobs → a job); `workspace.subject` is the identity and only changes by `promote` of a draft. Callers of `moveTab` on the active tab must route "split the subject tab" (⌘\ on a chat) to `newGroup()` instead.
- `newChat` keeps its optional `draft` id (§16.2); `newGroup()` mints a fresh draft. Callers that mean "a new chat here" must pass a fresh `draft`, or the single draft-less newChat workspace is reused.
- `commit(next, record)`: forget history entries whose tab is gone, record the selection (unless Back/Forward/promote), drop workspaces that are not shown, not built up (more than the lone subject tab on its subject), and not in history. `closeWhere` also forgets history entries by ref.
- Store: `load, place, newGroup, navigate, promote, go, focusGroup, setActive, closeTabs/closeTab/closeGroup/closeOthers/closeWhere, moveTab, cycleTab, resize, setDirty, clearSeq, _reset`. `back/forward` and `navigate`'s `{replace}` are gone; `promote(tabId, ref)` is a no-op if the tab was closed meanwhile (as `promoteTab` was). `focusedChatId` is the chat id of the focused workspace's **subject** (a chat, or a tool/file subject of a chat).
- Persistence: key `patch.layout.v4`; decode runs `violation()` and throws `LayoutCorruptError`. v3/v2 are read into one `LegacyLayout` (`layout/legacy.ts`, `layout/migrate.ts`) and `fromLegacy` converts it; per-tab history is not carried. Every empty legacy group becomes its own draft (§16.2). `boot.ts` saves on any change of root, focus, workspaces or history.

## 18. Splits inside a group (supersedes §16.1 and the drop-edge rows)

A split no longer makes a group. `Workspace.splits` holds trees of the workspace's own tabs (`model/splits.ts`), built and resized by the same `tree.ts` as the groups, which is generic over its leaf. `activeId` stays the one selection: what a group shows is the split its active tab is in, else that tab. The `drop-edge` intent is `split`, aimed at the tab whose pane it lands on. Closing the subject tab hands the workspace to another side of its split (`heirOf`). A v4 layout saved before this has no `splits` and loads with none.
