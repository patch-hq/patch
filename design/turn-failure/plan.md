# Turn lifecycle: facts only

Patch acts only on facts stated by Claude/the provider, the OS, or the user. Anything inferred from timing, silence or regex over prose is removed.

## How a turn ends (the only outcomes)
- finished: the provider's own record says so (result / end_turn in the runner's out.jsonl or Claude's session jsonl).
- failed: the provider returned an error. Shown as a short human headline + the provider's verbatim text under Details.
- stopped before finishing: the provider process exited with no result and no error. One plain line, no Details. Retry / Continue buttons.
- waiting on a usage limit: the provider stated a limit with a reset time. Parks until then per the user's limitBehaviour setting.
- stopped: the user pressed Stop.
There is no "interrupted" state. A host restart doesn't end a turn (the runner survives and the host reattaches from disk).

## Facts Patch detects
1. Output: read from the runner's out.jsonl by byte offset, the single source. The socket carries input/kill and a "more on disk" nudge only. A turn completes when the host has read the file to its end and exit.json exists.
2. Finished: from the provider's own record, never from a host-tracked stop reason.
3. Provider error: verbatim, with structured fields (HTTP status, error.type) where the provider states them.
4. Process ended without a result or error: stated as such.
5. Stated limit with reset: park. Stated out of credit before the turn ran: fail over to the next account (a stated fact).
6. Real sleep: from the OS (powerMonitor / pmset), never from timer gaps.
7. Host restart: reattach from disk.
8. User Stop.

## Removed
- sleepWatch gap detection (sleptSince/onGap/self-wake hook), sleptThrough in failure, SLEPT_THROUGH_MESSAGE, linkDropCause SleepDetector labels. The dark-wake hold via pmset systemstate may stay.
- Retry ladder (park.scheduleRetry, recovery.nextRung, side-track retries, 529 retry), errorClass regex classification, isSessionAbort regex.
- Automatic sends on the user's behalf: recovery.settle's Continue injection / re-send after restart, failover, retry, credit return; unattended-child auto-continue; autoContinueInterrupted setting; creditResume starting turns from usage-probe observations (offer Continue instead; a stated resetsAt timer may still release a parked turn).
- The "Interrupted" status and its surface states.
- cutTurnMessage / "end_turn without result, settling as complete" / "ended mid-turn" error / runLoop "ended before the turn finished" guess: replaced by fact 1/2/4.
- durableTurn.launch ending a leftover live runner when a new turn starts.
- repeatFailureGuard.
- limitStall 20s timer.
- parseLimitResetsAt over prose; failover triggered by usage-probe estimates.
- Desktop host-watchdog kickstart (show "Host not responding" + Restart button instead).
- Server-queue stall sweep that promotes/stops a running tool after 180s.
- Delegate orphan sweep failing idle children (replace with: child's process exited).
- Surface: fold.ts clearTransientErrors / resumeFailedTurn / retry-attempt folding of sdk_error, web turnFailure.ts classifier, failureCopy, duplicated presentFailure. One TurnFailure display per surface (web, mobile).

## Fixed
- turn-runner EBADF: ignore `in` frames after Claude exits; crash guard in the runner.

## Separate track
Chat loading freezes the host (full-history scans on the event loop): owned by the "Fix Mac host event loop freezing" job.
