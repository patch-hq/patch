# Tabs / groups rework: design plan

Scope: `packages/web` desktop layout layer. Mobile behaviour is unchanged. Nothing here is implemented yet.

## 1. Diagnosis in one paragraph

Three things each own part of "what is on screen": the layout store (`stores/layoutStore.ts`, 1550 lines), the router URL (read by about 10 route bridges such as `routes/ChatPaneRoute.tsx` and `JobPaneRoute.tsx`) and a module-level back/forward stack (`components/NavHistoryControls.tsx:28`). The bridges only copy URL into layout (`ChatPaneRoute.tsx:20-26` explains why the reverse was dropped). About 31 `navigate('/chats/…')` calls and about 35 direct store calls therefore don't compose. Placement rules are spread across `openBeside.ts`, `browserLayout.ts`, `openArtifact.ts`, `openPad.ts`, `OpenableLink`, `FilesPage`, `uiStore.openFileInBrowser` and the AppShell chords. On top of that sit the 4-way rules inside `openTab` (`layoutStore.ts:904-1040`): `toolHomes`, `ONE_PER_WINDOW`, dirty-aware replace and `replaceOnly`.

The rework makes **the layout tree the only state**. The URL becomes output. History becomes a property of each tab. There is one function that opens things.

## 2. Ownership (one owner per responsibility)

| Responsibility                                                                | Owner                                                                                                                   |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| What is open, where, which tab is active, which group is focused              | `layoutStore` (the only mutable state)                                                                                  |
| Opening anything (UI, chords, links, notifications, boot)                     | `lib/open.ts` `openRef(ref, intent)`, which calls `model/place.ts` and then one store action                            |
| Where an open lands                                                           | `model/place.ts`, one pure function (§5)                                                                                |
| Focus                                                                         | `layoutStore.focusedGroupId`; a group takes focus on pointerdown and on any open                                        |
| Tab history                                                                   | `model/tab.ts` (push, replace, back, forward) on the tab. Browser and artifact tabs override through `TAB_KINDS[k].nav` |
| URL                                                                           | `layout/url.ts`: a `store.subscribe` outside React that calls `history.replaceState`. `parseUrl` is called once at boot |
| Tab identity key, title, icon, content, URL path, validation, dirty-awareness | `TAB_KINDS` (§6)                                                                                                        |
| "Is this tab dirty"                                                           | a field on the tab, written by `setDirty` (replaces the module-level `dirtyTabIds` set)                                 |
| Persistence and migration                                                     | `layout/persist.ts` and `layout/migrate.ts`                                                                             |
| Zen                                                                           | `uiStore.zenMode` (flag only); `GroupView` and `AppShell` read it                                                       |

## 3. Data model (`model/types.ts`)

One tree. A **group is a leaf of the pane tree**. The outer `Group[]` array, per-chat `layouts`, `toolHomes`, `usedAt` and `chatId` all disappear. A row of five groups is a row split with five children. Same-axis splits flatten (invariant in `tree.ts`).

```ts
type Ref = { kind: K; ...fields }          // discriminated union generated from TAB_KINDS field specs
interface Tab {
  id: string                                // opaque, stable across navigation and moves (not the ref key)
  entries: Ref[]                            // this tab's history, capped at 50 (20 persisted)
  at: number                                // index of the current entry
  pendingSeq?: number                       // one-shot jump target for a chat
  dirty?: boolean                           // never persisted
}
interface Group { type: 'group'; id: string; tabs: Tab[]; activeId: string | null }   // leaf
interface Split { type: 'split'; id: string; dir: 'row'|'column'; children: { node: Node; size: number }[] }
type Node = Group | Split
interface Layout { root: Node; focusedGroupId: string }
```

Notes:

- Tab id is separate from the ref key because a tab changes ref when it navigates. The ref key (`kindKey(ref)`) is how "already open?" is answered. It is a derived `Map<key, tabId[]>` memoised on the tree identity, so it costs O(tabs) per change and is fine at 1000 tabs.
- Sizes stay as fractions summing to 1 with `MIN_PANE_FRACTION`. The 420px group minimum is replaced by a per-row rule in `GroupView`: 20 groups scroll horizontally past the minimum width instead of squeezing.
- The artifact signed URL leaves the descriptor. `Ref = {kind:'artifact', chatId, artifactId}` and the view asks the server for a fresh signed URL on mount. **Dependency:** check that `ArtifactPane` or the server already has a lookup; if not, add a tiny endpoint in step 2.
- New tab kinds that were previously separate routes: `newChat` (`/chats/new`, optional draft id) and `lifecycle` (`/lifecycle/:kind`). Everything that was a route is now a tab kind, so there is no route that renders outside the layout.

## 4. Store API (`stores/layoutStore.ts`, about 250 lines)

Actions (14):

| Action                             | Meaning                                                                                                                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place(plan)`                      | Applies a placement plan produced by `model/place.ts`. This is the **only** way opens mutate the tree                                                                        |
| `navigate(tabId, ref, {replace?})` | Push a ref onto a tab's history, or replace the current entry. Replace is used for new job → job and new chat → chat promotion, and for URL-less state changes               |
| `back()` / `forward()`             | Move the focused group's active tab along its history; browser and artifact tabs ask their `nav` adapter instead; a dirty tab refuses and says why                           |
| `focusGroup(id)`                   |                                                                                                                                                                              |
| `setActive(groupId, tabId)`        |                                                                                                                                                                              |
| `closeTab(tabId)`                  | Closing a group's last tab removes the group. The last group stays and shows its empty state (a "New chat" button). There is no jump to another chat                         |
| `closeGroup(id)`                   |                                                                                                                                                                              |
| `closeWhere(pred)`                 | For deleted things (spec/04). Closes tabs whose current ref matches and prunes matching history entries                                                                      |
| `moveTab(tabId, target)`           | `target` is `{group, index}` or `{group, edge}`. One action covers reorder, move to another row, and drop-on-edge split. Window detach is `lib/newWindow.ts` plus `closeTab` |
| `cycleTab(delta)`                  | ⌘⌥←/→                                                                                                                                                                        |
| `resize(splitId, i, delta)`        |                                                                                                                                                                              |
| `setDirty(tabId, bool)`            |                                                                                                                                                                              |
| `clearSeq(tabId)`                  |                                                                                                                                                                              |
| `_reset()`                         | Test only                                                                                                                                                                    |

Selectors (pure, in `model/select.ts`): `focusedGroup`, `focusedRef`, `visibleRefs` (the active tab of every group: feeds read-marking, dictation target, sidebar highlight), `findByRef(key)`, `groupOf(tabId)`, `canBack`/`canForward`.

**Dying actions:** `showChat`, `addGroup`, `closePane`, `setActivePane`, `reorderTab`, `moveTabToNewGroup`, `moveTabToGroup`, `splitWithTab`, `splitActivePane`, `resizeGroups`, `toggleTab` (becomes a 6-line helper in `open.ts`), `findTab` (selector), `openTab` (replaced by `place`). Also dying: the `lastClosedChat` and `emptiedByClose` module flags, `ONE_PER_WINDOW`, `toolHomes`/`toolClass`, `GROUP_COLOURS`, `showsOnlyChatlessPages`, `treeChat`/`withChat`, `isTabWindow` persistence special case (see §9).

## 5. Placement: one table (`model/place.ts`, about 150 lines)

`plan = place(layout, ref, intent, ctx)` is pure and returns a plan (`focus tab` / `navigate tab` / `insert tab at` / `split group` / `window`).

Order of rules for every intent: (1) a `singleton` kind (see §6) already open anywhere → focus it. (2) Otherwise the row for the intent.

| Intent           | Who sends it                                                                                                | Result                                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `here` (default) | Sidebar click, Jobs/Pads/Triage/Settings nav, job rows, boot and deep link, notifications                   | Ref already open anywhere → focus that tab and its group. Else focused group's active tab is dirty or the group is empty → insert a new tab after the active one. Else `navigate(active, ref)` (pushes that tab's history) |
| `tab`            | Middle click, "Open in new tab", the **+** menu                                                             | New tab right after the active tab in the focused group, activated. Opens even if the ref exists elsewhere (non-singleton)                                                                                                 |
| `side`           | "Open to the side", plain clicks on links inside content (chat file/artifact/pad links, run links on a job) | Focused group has a neighbour on its right in a row split → behave as `here` inside that group (reuse it). Else split the focused group to the right with a new group containing the tab                                   |
| `window`         | "Open in new window", ⌘-click                                                                               | `openRefInNewWindow(ref)`; no layout change                                                                                                                                                                                |
| `tool`           | Files / Terminal / Browser buttons in the chat bar, chords `⌥E`, `` ⌃` ``, `⌘⇧'`                            | Ref open → focus. Else new tab inserted right after the owning chat's tab, in that chat's group (focused group if the chat isn't open). Title reads "Files · <chat>"                                                       |
| `drop-tab`       | Dropping a dragged tab on a tab row                                                                         | Insert at the marker index, in that group                                                                                                                                                                                  |
| `drop-edge`      | Dropping a dragged tab on a group's outer edge zone                                                         | Split that group on that side. Same-axis parent → sibling inserted, no nesting                                                                                                                                             |
| `drop-outside`   | Release outside the window                                                                                  | `window` intent plus `closeTab`                                                                                                                                                                                            |
| `promote`        | New job saved, new chat first message sent                                                                  | `navigate(tab, ref, {replace:true})`: same tab, no history entry                                                                                                                                                           |

Dirty rule is the single sentence in `here`/`side`: a dirty tab is never navigated away from. `back`/`forward` on a dirty tab is refused with the existing "Can't go back / unsaved changes" error.

`ChatHeader` wiring: right-click and modifier handling is one shared hook `useOpenable(ref)` returning `{onClick, onAuxClick, onContextMenu, menu}`. Every openable in the app uses it.

## 6. TAB_KINDS (`layout/tabKinds.tsx`, about 220 lines)

One table; replaces `tabKey`, `isTabDescriptor`, `toolClass`, `tabChatId`/`tabTitle`/`tabIcon` (`PaneArea.tsx:140/151/212`), `TabContent` (`:750`) and the per-route bridges.

```ts
TAB_KINDS[kind] = {
  id: ['chatId','path'],        // fields forming the identity key (and validated string fields)
  data: ['page'],               // non-identity fields (e.g. settings sub-page)
  title(ref, ctx), icon(ref),   // ctx: chat names from chatStore
  chatId(ref): string|null,     // which chat this belongs to (sidebar highlight, focused-chat selectors)
  path(ref): string,            // URL output
  parse(url): Ref|null,         // URL input, boot only
  Content,                      // lazy component
  singleton?: true,             // focus instead of duplicating, for every intent
  nav?(tab): {canBack, canForward, back(), forward()},   // browser, artifact: drive the page, not tab history
  dirtyAware?: true,            // file, job
}
```

Kinds: chat, newChat, terminal, browser, file, files, hostFiles, jobs, job, settings, pads, pad, newPad, triage, inbox, artifact, lifecycle.

Singletons: terminal, browser (one PTY / view per chat), triage, hostFiles, settings, inbox, jobs, pads.

The mapped type `Ref` and the runtime validator both derive from the `id`/`data` field lists, so adding a kind is one entry.

## 7. History model

- Every tab carries `entries` and `at`. Navigating inside a tab (`here` on an active tab, Settings sub-pages via `navigate`, job opened from the Jobs list, new chat → chat is a replace) pushes. Forward entries are truncated on push, as in a browser.
- The top bar's back/forward (`components/TopBar.tsx`, once, at the start of the top-left group's tab row) call `store.back()`/`forward()`. They read `canBack`/`canForward` from the focused group's active tab. ⌘←/→ are bound once, in the same component. The ~10 mounted copies and the module-level stack die, so the "⌘← fires twice" bug can't recur.
- Browser tab and artifact tab: `TAB_KINDS.browser.nav` returns the host's `canGoBack`/`canGoForward` (already in `BrowserView.tsx:780`) and sends the back/forward commands. `BrowserView`'s own back/forward buttons are removed. A browser page navigation is not recorded in tab entries (the host owns it).
- A ref that no longer exists (deleted chat): `closeWhere` prunes the entries and clamps `at`. Back never lands on a hole.

## 8. URL

- Output: `layout/url.ts` subscribes to the store once at boot (not a React effect, so no StrictMode double-run). When the focused group's active tab ref changes, it calls `history.replaceState(null, '', TAB_KINDS[k].path(ref))`. The router never sees it.
- Input: `parseUrl(location)` runs once in `layout/boot.ts` at boot, deep link, and new-window open. The result goes through `openRef(ref, 'here')`. On a reload it's already open, so it just focuses. `lib/appNavigate.ts` (notification / push deep links) becomes `openPath(path, intent)` = `parseUrl` + `openRef`.
- React Router remains only for bare windows (`/menubar`, `/voice-overlay`, `/sidebar-window`, `/welcome`, `/connect`). The shell's second `<Routes>` block (`AppShell.tsx:783-795`) collapses to one `PaneArea`. All `*PaneRoute.tsx` bridges and `useRouteOpenTab` are deleted.

## 9. Persistence and migration

Persisted shape `patch.layout.v3`: `{ v:3, root, focusedGroupId }`; tab `dirty` stripped, history capped at 20. Writes go through one trailing-edge write (250 ms) plus flush on `pagehide`. At 1000 tabs a synchronous `JSON.stringify` per action would stall. This is output-only, so it is not a syncing effect.

**Migration `v2 → v3`** (`layout/migrate.ts`, pure, exported, heavily tested). Input is the current shape: `groups[]`, each `{id, chatId, root, activePaneId, toolHomes, layouts: Record<chatId, {root,...}>, size, usedAt}`.

1. Each v2 group's live pane tree maps 1:1 onto a subtree: pane leaf → `Group`, pane split → `Split`. The v2 groups become a row split of those subtrees, with the old sizes.
2. Each stashed per-chat layout (`layouts[chatId]`) has all of its tabs flattened and appended, in order, to the **first leaf group of that v2 group**, skipping a tab whose key is already there. Nothing is dropped: the test asserts `keys(out) ⊇ keys(in)` for every fixture.
3. v2 tab `{id, descriptor, pendingSeq}` → `{id: fresh, entries:[ref], at:0}`. The artifact `url` is dropped (resolved at render). The v2 focused group and pane become `focusedGroupId`.
4. `v1` (single tree) is wrapped as one v2 group and then follows the same path.
5. The v2 key is left in place, untouched, so a downgrade still works (`v3` written beside it). Removing it is a later release.

**No silent fresh start.** An invalid tab or an unparseable payload throws `LayoutCorruptError` carrying the raw value and the path of the bad node. Boot catches it, `console.error`s it, and shows a blocking panel: the error, "Copy raw layout", and a "Start fresh" button. Starting fresh is the user's explicit act. The old garbled-means-fresh path (`loadLayout`, `layoutStore.ts:513`) is gone.

**Detached tab windows.** `lib/newWindow.ts` opens `urlFor(ref)?tabWindow=1`. `layout/boot.ts` sees `tabWindow=1`, starts one empty group, opens the URL via the normal read-once path, and passes `persist:false`. `TabWindowRoute.tsx` and its bespoke parsing are deleted.

## 10. UI structure

- **No group header.** Each group is: tab row, then the active tab's content. Tab row = Chrome-style tabs, × on active/hover, **+** as a small tab at the end. The first group's row starts with the top bar (back/forward). **+** opens the `useNewTabItems` menu (kept, moved).
- **Chat bar** (`components/ChatBar.tsx`) is the first thing inside a chat tab's content: project · host on the left; Files, Browser, Terminal, read-aloud, archive, ⋯ on the right. It replaces most of `ChatHeader.tsx` (1179 lines). Title and rename move to the tab's context menu ("Rename") and the ⋯ menu. The Editor button is gone.
- **Group colours and numbers** (`GroupNumber.tsx`, `.g1..g5` CSS, sidebar number chips, `groupColourClass`) die because groups are no longer tied to chats. The mockup shows none; confirm in review.
- **Zen**: `zenMode` flag stays in `uiStore` with `useZenMode` for fullscreen. `AppShell` hides sidebar and top bar; `GroupView` for the focused group renders only the active tab's content and no row; other groups render nothing. The CSS hide-list at `index.css:~20575` shrinks to the 6 rules that declutter **inside** a chat (status list, composer tools, banners). The pane/group rules go. `Esc` and `⌘.` are one keymap action `zenExit`, ignored if a popover/modal already consumed the key (`defaultPrevented`).
- **Scale**: only the active tab of each group is mounted (≤20). The tab host portal (`PaneArea.tsx:252-310`) is kept so a moved tab doesn't remount. Tab rows render light tab buttons, shrink to icon-only, scroll horizontally, and scroll the active tab into view. A "All tabs" menu (searchable) lists everything. Each `GroupView` subscribes to its own group by identity, so an edit in one group doesn't re-render the other 19.
- **Browser tab**: `driveState` (`lib/browserHandoff.ts:226`) returns `'user'` unless the host reports `driver === 'agent'`; the "agent driving / Take over" chip shows only on `'agent'` and `'needs'`. A browser tab the user opens starts with the address box focused. `browserHandoffStore.views` loses its "is a tab open" duty (open-ness is `findByRef`); it keeps only the mini/inline preview mode.
- **Drag**: payload `{tabId}`. Tab rows show an insertion marker; a group's outer quarter shows the four edge zones; no middle zone.

## 11. New file layout and expected size

| File                                                                | Lines           | Replaces                                                                                            |
| ------------------------------------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------- |
| `model/types.ts`                                                    | 60              | types in `layoutStore.ts`                                                                           |
| `model/tree.ts` (pure split/insert/remove/flatten/resize/normalise) | 220             | `rebuild`, `splitTree`, `splitRoot`, `neighbourLeaf`...                                             |
| `model/tab.ts` (history ops, key index)                             | 110             | `tabKey`, `dirtyTabIds`                                                                             |
| `model/place.ts`                                                    | 150             | `openTab`, `openBeside`, `browserLayout` placement, `openArtifact`/`openPad` placement, `toolHomes` |
| `model/select.ts`                                                   | 80              | `focusedChatId`, `activeChatOf`, `findTab`...                                                       |
| `layout/tabKinds.tsx`                                               | 220             | 3 switches in `PaneArea`, `TabContent`, `isTabDescriptor`, route bridges                            |
| `stores/layoutStore.ts`                                             | 250             | 1550                                                                                                |
| `layout/persist.ts`                                                 | 80              | `persistState`, `loadLayout`                                                                        |
| `layout/migrate.ts`                                                 | 160             | `parse*` functions, legacy v1                                                                       |
| `layout/url.ts` + `layout/boot.ts`                                  | 130             | 8 `*PaneRoute`s, `IndexRedirect`, `TabWindowRoute`, `appNavigate`                                   |
| `lib/open.ts` (`openRef`, `useOpenable`, `toggleRef`)               | 150             | `navigationOpen`, `openBeside`, `openArtifact`, `openPad`, `browserLayout` placement part           |
| `components/PaneTree.tsx`                                           | 100             | `PaneNodeView`                                                                                      |
| `components/GroupView.tsx`                                          | 180             | `Pane`, `GroupCard`, `HeaderScope`, `LeaveEmptyGroup`                                               |
| `components/TabRow.tsx` + `TabButton.tsx`                           | 330             | `TabBar`, `PaneTab`                                                                                 |
| `components/useTabDrag.ts` + `DropZones.tsx`                        | 200             | drag code in `PaneArea.tsx`                                                                         |
| `components/TabHost.tsx`                                            | 80              | `HostedTab`, `TabSlot`                                                                              |
| `components/TopBar.tsx`                                             | 90              | `NavHistoryControls` (141)                                                                          |
| `components/tabMenus.ts` (+ menu, all-tabs list)                    | 180             | `tabContextItems`, `useNewTabItems`                                                                 |
| `components/ChatBar.tsx`                                            | 350             | `ChatHeader` shrink (1179 → ~350 incl. rename/⋯ menu moved)                                         |
| **Total new**                                                       | **about 3,100** |                                                                                                     |

Comparison with the current layer: `layoutStore` 1550 + `PaneArea` 1265 + `NavHistoryControls` 141 + route bridges ~230 + `openBeside`/`browserLayout`/`openArtifact`/`openPad`/`navigationOpen` ~310 + `TabWindowRoute` 60 + `GroupNumber` 51 + `ChatHeader` 1179 is about **4,800** lines. The new layer is about **3,100**, a 35% cut. **This misses the "halve it" target.** Leaving `ChatHeader`/`ChatBar` out of both sides, it is 3,620 down to 2,770, a 23% cut. What grows or is new: `TAB_KINDS` (220), `migrate` (160), `persist` (80), `place` (150) and the new All-tabs list. The `PaneArea` rewrite is the other part of the shortfall: drag, menus and the tab row are real behaviour that moves rather than disappears. If the owner wants a harder cut, the levers are dropping the All-tabs menu, the v1 migration and the `side` neighbour-reuse rule. Tests are not counted.

## 12. Callers that change

Grouped; every one becomes `openRef(ref, intent)` or `useOpenable(ref)`.

- **Sidebar** (`Sidebar.tsx`, 8 store uses, 3 navigates): chat rows, Jobs/Pads/Triage/Settings nav, Files nav use `useOpenable`, so the right-click menu is Open · Open in new tab · Open to the side · Open in new window. Delete `handleRowClick`'s direct-store bypass. Row highlight = `visibleRefs`. Delete group number chips and the drag-chat-to-group targets (a dragged chat row drops on a tab row or an edge like a tab).
- **AppShell** (14 store uses, 8 navigates): chords use `toggleRef`/`openRef`; `⌘W` = `closeTab(focused active)` and on a lone chat just closes (no swap); `⌘⇧'` opens `hostFiles` only via its own chord; Esc/⌘. = `zenExit`. Delete the second `<Routes>` block.
- **Content links**: `OpenableLink.tsx`, `LinkFileCard`, `toolRenderers`, `FilesPage`, `uiStore.openFileInBrowser`, `openArtifact.ts`, `openPad.ts`, `PadsPage`, `NewPadPage`, `PadPane`, `TriagePage`, `JobBar`, `RunningList`, `SideThreadsPanel`, `DelegateToolCall`, `AgentMessageCard`, `ParentChatBar`. Intent is `side` by default for links inside content, `here` for list rows. `openArtifact.ts`/`openPad.ts` shrink to 1–2 line wrappers or go away.
- **Routes**: `NewChatRoute` (7 navigates; the send promotes with `navigate(replace)`); `JobEditorRoute` (`leaveEditor` and the 3 call sites at `:897,1167,1181,1195` go; after save the tab stays and shows saved state; a new job `promote`s); `SettingsRoute` (`settingsPageRequest` becomes the ref's `page` data field and sub-page changes `navigate`); `JobsRoute` (job open = `here`, so Back returns to the list); `HostsPage`, `WelcomeRoute`, `LifecycleRoute` (now the `lifecycle` kind).
- **Lib**: `archiveNav.ts`, `duplicateChat`, `serverNotify`, `dictationTarget`, `directCall`, `ViewPositionSync`, `useNavigationGuard`, `useComposerInput`, `SnoozeSheet`, `NotificationBell`, `Composer`: replace `navigate('/chats/…')` with `openRef(chatRef, 'here')` and read the focused chat from `select.ts`. `lib/appNavigate.ts` becomes `openPath`.
- **Browser**: `browserLayout.ts` (92 lines) shrinks to `dismissBrowser`; `openBrowserLarge`/`closeBrowserLarge` become `openRef(browser, 'tool')`/`closeTab`. `BrowserView` drops its back/forward and keeps one close action (the tab ×). `BrowserHandoffPanel` follows.
- **dev**: `dev-harness.tsx` (12 store uses) is rewritten against the new API.

## 13. Deleted

`routes/{ChatPane,JobPane,JobsPane,SettingsPane,PadsPane,TriagePane,InboxPane}Route.tsx`, `IndexRedirect.tsx`, `TabWindowRoute.tsx`, `NavHistoryControls.tsx`, `lib/openBeside.ts`, `lib/navigationOpen.ts`, `components/GroupNumber.tsx`, the `Group[]` layer and per-chat layouts, `toolHomes`, `ONE_PER_WINDOW`, `lastClosedChat`/`emptiedByClose`/`LeaveEmptyGroup`, `dirtyTabIds`, `tabKey`/`isTabDescriptor`/the three title/icon/chatId switches, `pendingSeq` mirroring, the group-colour CSS, the zen pane hide rules, `BrowserView` back/forward, the `backForwardNoNewTab` special case (`replaceOnly`).

## 14. Tests

Vitest, in `src/__tests__`:

- **Rewrite**: `layoutStore.test.ts` (837 lines) becomes `model/tree.test.ts`, `model/place.test.ts` (table-driven, one row per §5 row), `model/tab.test.ts` (history), and a small `layoutStore.test.ts`. `PaneArea.test.tsx` (811) becomes `GroupView`, `TabRow` and `DropZones` tests. Rewrite `AppShell`, `Sidebar*`, `OpenableLink`, `ChatHeader` (→ `ChatBar`), `JobEditorRoute*`, `NewChatRoute`, `openArtifact`, `pads`, `TriagePage`, `IndexRedirect`, `newWindow`, `directCall`, `dictationTarget`, `BrowserHandoffPanel` for the new API (mostly mechanical: swap setup, same assertions).
- **Delete**: `backForwardNoNewTab.test.tsx` (the concept is gone), `IndexRedirect.test.tsx`.
- **New**: `migrate.test.ts` (fixtures of real v2 and v1 payloads: multi-group, stashed per-chat layouts, dirty/pending fields, unknown kind → throws, property `keys(out) ⊇ keys(in)`); `url.test.ts` (round-trip `parse(path(ref))` for every kind); `persist.test.ts` (corruption is loud, 1000-tab write cost); `scale.test.ts` (1000 tabs, 20 groups: open, move and close stay under a time budget, and a change in one group re-renders only that group).
- **Playwright** (`e2e/`): rewrite `panes-and-tabs`, `tabs-drag-menus`, `tabs-look`, `zen-mode`, `back-returns-to-origin`, `nav-history-position`, `job-editor-back`, `job-group-picker`, `artifact-tab`; update the roughly 15 other specs that use pane/group selectors by selector swap. New specs: `tab-history` (per-tab back/forward, sidebar click pushes, dirty tab not replaced), `open-intents` (the four right-click choices, middle click, ⌘-click), `jobs-save-stays-open`, `browser-user-driven`, `five-groups`, `migration-reload` (seed v2 localStorage, boot, assert every tab present).
- A failing test means a missing row in the placement table or `TAB_KINDS`, not a patch.

## 15. Spec update (final step)

`spec/14-design-web.md`: rewrite `## Layout (desktop)` (lines 61–63, "three levels" → tabs-top-level), `## Groups` (91–112, replace with the group-is-a-tab-set text), `## Panes and tabs` + `### Opening things` + `### Keyboard` (114–149: placement table, per-tab history, drag rules, tool tabs, URL output-only), and add a short **Back/Forward** paragraph and a **Zen** paragraph. Delete the superseded text (per-chat layouts, "Open in new group", group header, "Add as tab" zone, Editor button, Zen CSS description at line ~407). Also touch the `## Chat panel header` section (1089) for the ChatBar, and `§ Browser` for the user-driven start. Concise; no history of the old behaviour.

## 16. Risks

1. **Tab content state across moves and navigation.** A tab that navigates swaps its content component. Chat scroll/composer state is keyed by chat id in existing stores; verify nothing relies on the tab component staying mounted per chat. Check `ChatRoute`, `Composer` and `FileEditorTab` drafts in step 4.
2. **Plain click replaces the active tab, including a chat.** Clicking a sidebar chat while viewing a chat replaces it (back returns). This is the approved model. Content links default to `side` so reading a chat is not interrupted. Please confirm that default.
3. **Duplicates through history.** Back can land a tab on a ref another tab already shows. Allowed (the key index prefers the focused group); only opens dedupe. Flagging in case it should be forbidden.
4. **Migration volume.** Stashed per-chat layouts could add many tabs to the first group. The "All tabs" menu and horizontal scroll make this tolerable; we preserve everything as asked. Consider offering "close all but the first N" later.
5. **Persistence size and speed** at 1000 tabs × history; mitigated by the 20-entry cap and debounced writes; measured in `scale.test.ts`.
6. **Artifact signed URL lookup** may need a small server endpoint (public-product compat rule: the wire message must stay compatible with older clients, so add, don't change).
7. **Breaking old windows and links.** Old deep links (`/chats/x`, `/jobs/x`, `/settings/page`) keep working through `parse`. Keep one `parse` per old path shape.
8. **Mobile.** Mobile shares `PaneArea`'s tree via CSS. Run the mobile Playwright project in step 4 and keep its output identical (single visible group; tab row hidden).
9. **Public product:** the personal-check ratchet (`node scripts/personal-check.mjs`) must not regress; no Tom-specific strings in the new kinds or menus.
10. **Large PR risk.** Steps land behind one branch, but each step leaves `pnpm verify` green (see §17).
11. **Open decisions for the owner**: group number chips dropped; `side` default for in-content links; singleton list; flattening of stashed layouts into the first leaf; "Start fresh" blocking panel for corrupt layouts.

## 17. Implementation steps (one agent each)

Brief passed to every agent: handles scale (1000 tabs, 20 groups); LESS code (target halving the layer, and say why if something grows); clear code; well-organised files; no special cases or patches; no state synced into other state by effects, timers or sweeps; no pointless comments; one named owner per responsibility (§2); no fallbacks that hide errors; a failing test means a missing fact in the design, not a special case; Patch is a public product (read `CLAUDE.md`); `pnpm verify` stays green.

| #   | Step                                                                                                                                                                                                                                                                                                                                                                                                                           | Depends on       | Parallel with           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | ----------------------- |
| A   | **Browser tab fix**: `driveState` default to user, address box focus, remove duplicate close-like controls, `views` map duplication. Independent of the rest; lands first as its own PR                                                                                                                                                                                                                                        | none             | everything              |
| B   | **Model + tests**: `model/*`, `layout/tabKinds.tsx` (kinds, keys, titles, paths, parse), `layout/migrate.ts`, `layout/persist.ts` with all unit tests (tree ops, history, placement table, migration fixtures, URL round-trip, scale). No UI                                                                                                                                                                                   | none             | A                       |
| C   | **Store + open API**: new `layoutStore.ts`, `lib/open.ts`, `layout/url.ts`, `layout/boot.ts`; temporary adapter is **not** allowed, so C ends with the old layer deleted and the app compiling only once D and E land. C and D are therefore developed on the same branch back to back                                                                                                                                         | B                | A                       |
| D   | **Group UI**: `PaneTree`, `GroupView`, `TabRow`, `TabButton`, `TabHost`, `useTabDrag`/`DropZones`, `TopBar` (back/forward, ⌘←/→), tab menus, All-tabs list, zen rendering and CSS shrink, `ChatBar`                                                                                                                                                                                                                            | B (C for wiring) | E once C's API is fixed |
| E   | **Callers**: the §12 groups, in three sub-parts that can run in parallel once C's `openRef`/`useOpenable` signatures are frozen: (E1) Sidebar + AppShell + chords + routes collapse; (E2) content links, artifact/pad/files/browser openers, `BrowserView` nav adapter, `ArtifactPane` adapter + signed URL; (E3) jobs (save stays open, new → job promote), `NewChatRoute` promote, Settings sub-page history, lifecycle kind | C                | each other              |
| F   | **Tests and e2e**: rewrite Vitest and Playwright suites per §14; new e2e specs; mobile check                                                                                                                                                                                                                                                                                                                                   | D, E             | G                       |
| G   | **Spec**: `spec/14-design-web.md` per §15 and the dev-harness update                                                                                                                                                                                                                                                                                                                                                           | D                | F                       |
| H   | **Verification pass**: `pnpm verify`, personal-check, real-browser run of the mockup scenarios (index, split, open-menu, drag, browser, zen) against screenshots in `/tmp/patch-tabs-ux`, 1000-tab / 20-group manual check, reload-with-v2-data check                                                                                                                                                                          | F, G             | none                    |

Order: **A ‖ B → C → D → (E1 ‖ E2 ‖ E3) → (F ‖ G) → H.** C and D must merge together; everything before that point keeps the old layer working. A can ship any time.

## 18. Decisions (reviewed)

1. Group number chips and colours: dropped.
2. Links inside content open with `side`; sidebar and list rows use `here`.
3. Singleton list as in §6. History may land a tab on a ref another tab shows; only opens dedupe.
4. Tool tabs open as a new tab right after the chat's tab.
5. Migration takes each v2 group's LIVE tree only. Stashed per-chat layouts are not carried over: they are re-derivable (every chat is in the sidebar) and flattening them would bury the user in tabs. v1 (pre-groups) is not migrated; with no v2/v3 key the app starts with one empty group.
6. The layout is a re-derivable store: an unreadable payload is `console.error`ed with the raw value and reported once as an error toast saying the saved tab layout couldn't be read and was reset, then the app starts with one empty group. No blocking panel.
7. No "All tabs" menu: tabs shrink to icon width and the row scrolls; the + menu's search finds things.
8. Keep neighbour reuse for `side`.
9. Persist synchronously on each change unless `scale.test.ts` shows a real cost; only then add the trailing write, and say so.
