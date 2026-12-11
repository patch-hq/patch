# Golden prompts

The exact text Patch hands to a model, captured from the code as it was before the prompt
catalogue (`BUILD-PLAN.md` part 0). They are the proof that moving a prompt into the catalogue
changed no wording. Do not edit a file by hand.

- `prompts/<key>.txt`: one file per prompt and per branch where the text differs (provider, strictness, with or without an optional piece). Keys are lower-case and dot-separated: `goal.judge.prompt.full.appeal`, `agent.append.codex.manager`, `tool.patch_notify` (description, then one `[param]` line per parameter description), `note.goal-set`.
- `manifest.json`: key to sha256 of the file. `index.ts` reads it: `goldenKeys()`, `goldenPrompt(key)`, `goldenHash(key)`.
- Captured by `packages/host/test/prompt-goldens/cases.ts`, which calls the code that builds each prompt, with fixed slot values. `packages/host/test/prompt-goldens.test.ts` fails if that code's output stops matching the files.

A part that moves text keeps its key and asserts that the catalogue's render equals `goldenPrompt(key)`. When the catalogue owns a prompt, the host case for that key renders through the catalogue too, so the same file is checked against what is really sent.

An intended wording change regenerates the files with `PROMPT_GOLDEN=update pnpm --filter @patch/host exec vitest run test/prompt-goldens.test.ts`. That is a wording change and needs Tom's agreement.

## Not captured yet

These are built inside a class method or a closure, so they cannot be rendered without a fixture
or without moving code. Part 1 captures each from the unchanged code (first extracting it as a
pure function with no text change) before moving its wording:

- Notes: Manager `Finished`, `Handoff` (`chat/specialThread.ts`), `Open chats` (`chat/preflight.ts`), skill re-run (`chat/prompt.ts`), `Voice conversation` (`chat/voiceBridge.ts`), side-branch send-back (`chat/branchGraph.ts`), `Document edited` and `New comment` (`docEditor.ts`), `Meeting context` (`meeting.ts`).
- Turn text: the six `[watch]` templates (`watch.ts`), the goal runner's other nudge lines, the job `ran late` line (`server/src/jobs/dispatcher.ts`), the voice call-push fact lines inside `voiceAgent` links, and the browser's direct OpenAI instruction (`web/src/lib/openaiDirect.ts`).
- Host-verified background list for the judge (`chat/goalJudgeInput.ts`), `denyForDocMode` text, and the free-text refusals inside tool results.
