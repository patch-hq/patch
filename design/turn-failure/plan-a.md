# Part A: approved plan (agent 01M9GBBVDYTC43HN205BC1HG6Z), with the parent's amendments

As proposed: OutReader reads out.jsonl by offset as the single source; the socket carries in/end/kill plus a {t:'more'} nudge; the turn completes at end of file plus exit.json; one drain path for fresh, reattach and already-exited; RunnerLink slimmed; duplicate replay loops collapsed; durableTurn split into outReader.ts / runnerLink.ts / durableTurn.ts; persistentRun deleted; cutTurnMessage / describeCut / end_turn settle / runLoop guess deleted; TurnStoppedError; launch never kills a live leftover runner (a live one is a loud typed error, not killed); EBADF guard + runner crash guard; RUNNER_PROTOCOL bumped to 2; nudge reads coalesced (one drain per tick).

Amendments:
1. "Finished" is anything Claude itself states in out.jsonl: a `result`, OR a final main-thread assistant message with stop_reason end_turn (not a sub-agent's, i.e. parent_tool_use_id null) after which the process exited cleanly. Both are Claude's own words in the file, not host-tracked state. Only when neither is present is it turn_stopped. Today's incident (end_turn written, result missing) must come out as a normal finished turn.
2. Wire: code `turn_stopped` with message `""` (no Patch text). Don't add a `details` field; log the exit code and signal on the host instead.
3. Remove the runner's orphan-idle timer: claude runs to completion whether or not a host is attached; the files are the handoff.
4. Codex: remove the 60s thread/read watchdog and the "outcome is uncertain" error now; process exit → TurnStoppedError, and turn/completed → finished.
5. ACP: AcpClosedError → TurnStoppedError, as proposed. Staying off the disk path is fine.
6. failure.ts: keep your hunk minimal and isolated (TurnStoppedError → turn_stopped, settles errored, no retry). Part B is rewriting the rest of that file.
7. The host also fills the wire field Part C defines: `error.provider = { name, status?, type?, text }` on any provider error, with `text` the provider's verbatim error and `status`/`type` only where the provider states them (e.g. the structured JSON in Claude's "API Error: 529 {...}"). `name` is the provider the chat uses. Coordinate the schema with Part C's wire module (packages/wire); if C's PR hasn't landed, add the optional field in your PR exactly as specified here.
8. The code is `turn_stopped` (C proposed `turn_ended_without_result`; use `turn_stopped`).
