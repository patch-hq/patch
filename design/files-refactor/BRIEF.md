# Files — the agreed design and architecture

The screens are in this folder (`a1.html` … `p-d3.html`, built by `build.py`, every editor a real CodeMirror from
`_cm/entry.js`). They are the source of truth for what the user sees. This brief is what they do not show.

## What Files is

One feature, called Files everywhere (sidebar, phone tab, chat menu, specs, code). It replaces: the chat Files tree
tab, the Host files page/tab, the Document editor (sidecar, suggestions, comments, version history, Word import,
PDF export), the phone's chat Documents screens and the phone's host files browser + plain text editor, and Monaco.

Patch does not contain "an editor with its own file list and tabs". A file is an ordinary Patch tab. CodeMirror 6
does everything it can (editing, find/replace, go to line, folding, multiple cursors, language highlighting,
Markdown, YAML frontmatter, the unified change view). Patch owns only the shell: where files are found, how they
open, saving, and showing what agents changed.

## Desktop

- The sidebar has a Chats / Files switch at its top (`⌘E` toggles). Files mode replaces the chat list with:
  host button (switch host; offline hosts disabled; one host = a label), find button (`⌘P`), a Changed section,
  then the tree. Chats mode is the sidebar as it is today. The old sidebar "Files" nav item goes.
- The tree's header is the absolute path of its root, every segment clickable, starting at `/` (home shown as `~`).
  Clicking a segment re-roots the tree there. Beside it, a menu: a "Go to folder" box that completes paths as you
  type, This chat (when a chat is focused), Places, Hosts. Places = Skills (`~/.claude/skills`), Claude settings
  (`~/.claude`), the host's project folders, Home, Whole disk (`/`), plus folders the user pinned with
  "Add this folder to places". Pins are a user setting (synced across surfaces), per host.
- The tree is a real tree (expand in place), directories first then A→Z, dotfiles shown. Row menu: New file,
  New folder, Rename, Delete (asks first). Rows carry a mark for "changed since the last commit" and a live dot
  for "an agent is editing this now".
- Changed: files on this host that agents changed recently, newest first, each with the chat that changed it and
  when ("editing now" while it is happening). Clicking opens the file.
- Remembered per host across close and reload: tree root, expanded folders, sidebar mode. Open tabs persist via the
  existing pane layout persistence.
- A file opens as a pane tab (`file` ref keyed by host + absolute path, not chat). Plain click opens/focuses it
  using the existing opening rules; ⌘-click opens a new tab. The tab content is: a clickable path bar (host ›
  folders › file; clicking a folder re-roots the sidebar tree there and switches the sidebar to Files), the
  CodeMirror editor, and a status line (Saved / Saving… / the error; the agent note; Ln/Col; language).
- No Save button. Edits save automatically shortly after typing stops and on blur/tab close. A save carries the
  version it was based on; if the file changed on disk underneath and there are no local edits, the editor
  reloads in place keeping the cursor; if both changed, the editor shows the disk version against yours in the
  unified change view and the user keeps or undoes each chunk. A failed save says why in the status line and the
  tab keeps its unsaved mark. Nothing is ever silently dropped or overwritten.
- Changes are always on: CodeMirror's unified merge view against the file's git HEAD (no HEAD / not a repo = no
  baseline, plain editor). Each chunk has one "Undo change" control (reverts that chunk). No Git diff / Agent's
  edits toggles. When an agent edits an open file, the change appears live and the status line names the chat.
- `⌘P` (from anywhere): one box that takes a file name (fuzzy, recursive under the current tree root), a line of
  text (content search under the root, streamed, capped with a "more results" notice), or a typed absolute path
  (opens it / its folder directly). Empty box lists recent files. A scope chip shows the host.
- From a chat: the chat bar's folder button switches the sidebar to Files rooted at the chat's folder on the
  chat's host. A file path in a message, an edit tool row, and a `link_file` card open the file in a tab beside
  the chat (edit rows: scrolled to the change).
- Markdown opens in the same editor with heading/emphasis styling; no preview mode, no prose mode.
- One CodeMirror theme from the app palette, following light/dark live.

## Phone

- The Files tab reopens where the user left it (the last folder screen or file). Its top level: host chip
  (sheet: hosts, places, "Go to a folder" path box), search ("Find a file or a line"), Changed, Recent, Places.
- A folder is a list screen (folders first, files with size), with the path at the top, every segment tappable,
  `/` included. Back walks back the way the user came.
- A file opens full screen in CodeMirror in a WebView, bundled with the app like the terminal's xterm (nothing from
  the network): header with back, name, folder, find (CodeMirror's search), ⋯ (rename, delete); status line with
  Saved / the agent note. Same autosave, conflict and change-view rules as desktop. The change view's Undo
  button sits on its own row on narrow screens.
- Chat: a file link/card/edit row opens the file at the change; the chat header's folder button opens the chat's
  folder. The chat menu's "Documents" goes.
- No new APK: the editor page is JavaScript inside the app's own bundle (generated by `scripts/gen-editor-assets.mjs`), so it ships in an OTA update.

## Architecture

- One host file service by absolute path: list, read (content + version), write (baseVersion), create file,
  create folder, rename/move, delete (no recursion), HEAD content for a path (the change baseline), name search
  (bounded recursive index under a root), content search (`rg` when present, streamed, cancellable, capped),
  places. Extend the existing `patch.host_files.*` / `patch.host_search.*`; delete `patch.files.*`,
  `patch.file_op.*`, `file.write`, `patch.doc.*` and their routes, handlers and sidecar code.
- Agent changes: the host already sees every agent Edit/Write. It emits a host-scoped event when an agent starts
  and finishes writing a path (`{hostId, path, chatId, state: 'editing'|'done', at}`), fanned out to all of the
  account's surfaces (not only ones focused on the chat), and keeps a bounded recent-changes list per host that a
  surface reads on load. This replaces `patch.file_changed` and also tells open editors to re-read.
- The "you edited this document" note to the agent: a user save to a file inside a chat's folder still reaches that
  chat's next turn as a diff note, keyed by path, independent of which surface or tab saved it.
- Shared client logic lives in `packages/client` (web and phone both use it): the file service client, a file
  store (content + version cache with live invalidation, autosave with base version, conflict state), places +
  pins, recents, the remembered location per host, and the Changed list. Surfaces only render.
- Wire: raise `WIRE_PROTOCOL_VERSION` and the minimum protocol versions so old surfaces are told to update rather
  than failing silently.
- Specs: rewrite the Files sections of spec/14, spec/15, spec/03, spec/02, spec/04 to this design (spec first);
  delete the old sections rather than annotating them.

## Bar the work is judged on

- Handles scale: a folder with 10k entries, a 5 MB file, a repo with 200k files for search, 50 open tabs.
- Super fast: tree and file show the last known state instantly and refresh in place; no skeleton flashes on
  revisits; editor mounts once per tab; search streams.
- Less code overall. Where code grows, say why it must.
- Clear, well organised code; large files broken up. No special cases or patches; a failing test means a fact is
  missing from the design.
- Not reliant on checks, timers or sweeps when an event exists (the autosave debounce is the one timer).
- No fallbacks that hide errors (CLAUDE.md). No comments that do not tell the reader something they could not infer.
- Who owns each responsibility is clear (host owns disk truth and agent-change tracking; packages/client owns
  file state; surfaces render).
- Unit, integration and Playwright tests; the existing test suites pass; `pnpm verify` passes.
