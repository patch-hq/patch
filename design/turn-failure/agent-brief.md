# Brief for every agent on this refactor

Read plan.md beside this file first. It's the agreed design; don't re-open it.

You will be judged on:
- Handles scale: works with 10 or 1000x the test data (long chats, many concurrent turns, a host frozen for a minute).
- Less code. This is a removal refactor: the net line count must fall. If your part has to grow, say exactly why.
- Clear, well-organised code. Large files broken up where you touch them (at minimum, factor out the relevant pieces).
- No special-casing or patches. A failing test means a fact is missing from the design. Don't add a special case to make it pass; update or delete tests that assert removed guesswork.
- Not reliant on checks, timers or sweeps unless there's truly nothing better.
- No pointless comments.
- Ask of every responsibility: who owns it, and how do they learn it? The answer must be a stated fact.

Rules:
- Patch is a public product (see projects/patch/CLAUDE.md). Wire changes must keep older supported clients working or raise the minimum protocol version. No fallbacks that hide errors.
- Work in your own git worktree off origin/main, on your own branch. Never touch the main checkout at projects/patch (another chat uses it).
- Run the relevant unit tests plus `pnpm verify` (or the repo's equivalent) before you report.
- Open a normal (non-draft) PR but do NOT merge it. The parent reviews and merges.

- Resource rule: run every heavy command (builds, full or large test suites, Playwright/e2e, whole-repo typecheck, pnpm verify, packaging) through `~/.local/bin/heavy <command>`. It queues for a free slot, so waiting is normal. Stop dev servers and watchers when you are done.
