# Part C: approved plan (agent 01M9GBC4BTQSWTVHW9DGSNN5GV)

Approved as proposed, with these decisions:
- The code is `turn_stopped` (not turn_ended_without_result). error.provider = { name, status?, type?, text }, filled by the host (Part A).
- Part C owns ONE wire protocol bump to v5 covering: the `turn_stopped` code, `error.provider`, removing the `interrupted` chat state, the interrupted/retrying recovery lines (old records still parse and render nothing), `host.chat_facts.chats[].interrupted`, and the `autoContinueInterrupted` setting from the wire. Regenerate compat/contract.json. Part B2 removes the host/server behaviour behind those afterwards, so land the wire changes so that hosts still compile (remove emitters minimally, or leave host-side removal to B2 where the code is entangled — say which).
- Earlier attempts keep a compact failure line on the pager via the same component (as in mockup later.html).
- Drop presentFailure's ISO rewrite.
- daemon_unavailable is a connection notice, not a turn failure: show "Host connection lost" and clear it when the host comes back online (host.online is a stated fact). That's the only clearing kept.
- Verify the provider type strings against real Claude/Codex error samples (host logs in ~/.patch/logs and ~/.patch/turn-failures on this machine, and `patch logs --host Mac`).
