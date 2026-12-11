# Part B: approved plan (agent 01M9GBCBQW4AX3M05NS82420ZJ), split into PRs

Approved as proposed, with these decisions:
- B1 (host: sleep guessing, errorClass, retry ladder incl. 529, repeatFailureGuard, limitStall, parseLimitResetsAt). Starts AFTER Part A merges, because both touch chat/failure.ts and runLoop.
- B2 (automatic sends, interrupted state, autoContinueInterrupted, creditResume → stated-reset release + offer Continue): AFTER Part A and Part C. Part C owns the wire protocol bump (v5), including removing `interrupted` from the wire; B2 builds on it.
- B3 (desktop watchdog → "Host not responding" + Restart button on click only; server-queue): starts NOW. Remove the WHOLE stall sweep. Move expireAway onto the host-offline event and unstick onto host-online / turn-end events. No timers.
- B4 (delegate orphan sweep → fail the child on its process exit; remove noticeIdle too): after Part A.
- Real sleep from powerMonitor can come later; not needed now.
- Removing the 529 retry is intended: Claude Code retries overloads itself.
