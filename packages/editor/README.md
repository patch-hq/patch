# @patch/editor

CodeMirror 6 as Patch uses it, shared by web and phone. Plain TypeScript, no framework.

`createEditor(parent, options)` returns an `Editor` (see `src/editor.ts`). Autosave, hosts and file state are not here:
`@patch/client` owns them and the surface wires the two together.

The theme reads CSS variables only (`THEME_VARIABLES`); the page defines them from its palette, so light and dark follow
the page. Passing a `baseline` shows the unified change view against it, with one `.cm-undo-change` button per chunk.
