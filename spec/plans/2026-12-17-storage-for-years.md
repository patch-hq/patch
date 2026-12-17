# Storage for years of chats

## Why the current design breaks

Patch writes about 80 MB a day. One account already holds 12 GB on the server and 20 GB on the Mac, and nothing is ever removed. Four things turn that size into freezes:

1. A chat's record is one jsonl file that is read and parsed whole, synchronously, the first time anything touches the chat, then kept in memory for ever. A 40 MB chat costs 4–11 s on a cold disk, with the event loop blocked throughout.
2. Paging is not paging. Each page, peek or history call rebuilds the whole chat and then slices it.
3. The roster (`chat-index.jsonl`) is loaded whole at start and rewritten whole. 78% of its rows are hidden job runs.
4. History is kept three times (provider session files, the host's `events.jsonl`, the server's `chat-logs`), and tool-output blobs twice (host and server). Blobs are 75% of the bytes.

Earlier fixes put an index beside the jsonl: the host's sparse index, SQLite search, and the roster index. Each was a second copy that had to be kept in step, and none changed how the record itself is read. This plan replaces the store instead of indexing around it.

## Rules

- No request reads data in proportion to how much is stored. Every read is bounded: a page, a tail, a row.
- Nothing is held in memory because it was once read. Memory follows what is live (open chats, running turns), not history.
- One copy of each thing. The server holds the record. The host holds only what it needs to run a turn.
- Nothing is deleted. Size is handled by reading less, not by storing less.

## Design

### One database per account on the server

`accounts/<id>/patch.db`, SQLite in WAL mode, using `node:sqlite` (already shipped for search).

- `chats`: one row per chat, holding what the roster shows, indexed by `(hidden, updated_at)`, `folder` and `job_id`. The roster is a query, not a file loaded into memory. Only open chats are cached in RAM.
- `events`: `(chat_id, branch, seq)` as the primary key, plus `type`, `created_at` and a JSON body. A page is a range query on the key, so the last 50 messages of a 10-year chat cost the same as those of a new chat. Appends from a burst are batched into one transaction.
- `events_fts`: the existing FTS5 search, moved into the same database and kept by trigger. There is no catch-up pass and no separate file to drift.
- Job runs get their own table, `runs`. They stop being chats in the roster. A run is a row with its status and summary, and its events live in `events` like any other.

Every query has a `LIMIT` or a key range, and a test fails any query plan that scans a table.

### Keeping the event loop free

`node:sqlite` is synchronous, so a long write, checkpoint or index merge on the main thread would bring the freezes straight back. All database work happens in workers: one writer, which batches transactions and runs checkpoints, and readers for queries. The main thread only coordinates.

### What goes where

- Any event body over one size threshold goes to the blob store, with a reference left in the row. That applies to every event type, not only tool output.
- Search indexes messages, titles and summaries, not raw tool output. Indexing tool output would make the search index the biggest and slowest part of the database.
- Each event carries a format version, so old events are read as they are and never rewritten. Schema changes are versioned, and none may rewrite a whole table on a live database.

### Durability

The order is fixed: the blob is stored, then the event is committed durably, then the server acknowledges it, and only then does the host trim its copy. Crash tests cover each step. A host that cannot reach the server keeps writing to its outbox. The outbox has a stated ceiling and fails loudly when it reaches it. That host can still resume its own chats from the provider's session files.

### Backup

A consistent snapshot of the database (SQLite online backup) and the blobs together, an integrity check, and a restore that is tested. A product whose promise is to keep everything has to be able to give it back.

### Blobs

Large tool outputs go to one content-addressed blob store on the server (`blobs/ab/cdef…`), referenced from `events`. The host uploads a blob once and deletes its own copy when the server acknowledges it.

### The host keeps only what runs

- `events.jsonl` becomes an outbox: events the server has not yet acknowledged, plus the open turn. Anything acknowledged is trimmed.
- The host reads history from the server, a page at a time, like every other surface.
- Provider session files stay where they are. They are the provider's, and are only read to resume a chat.
- Per-chat copies of the Claude config (about 1 GB, about 5,900 copies) are replaced by one shared config.

### Nothing expires

Everything is kept: conversations, tool output, job runs, blobs and provider session files. The design has to stay fast at any size rather than stay small. Two things keep the disk sensible without losing anything:

- Each blob is stored once (on the server, not on the host as well), compressed. Tool output is text and compresses several-fold.
- The host's `events.jsonl` keeps only what the server has not yet acknowledged. That trims a duplicate, not the record.

### Cost at 10 years

About 30–45 GB a year before compression, so a few hundred GB after 10 years. Every read is indexed and bounded, so a page, the roster or a search costs the same at year 10 as at month 1. The only things that grow with size are disk and backup time.

## Migration

A one-off import streams each `chat-logs/*.jsonl` and `chat-index.jsonl` into `patch.db` in a worker thread, chat by chat, while the old store keeps serving. Chats written during the import are caught up before the switch. The server switches to the new store when the import finishes. The old files are kept until a verification run passes, then deleted. Until then, switching back is possible. The host trims its outbox on its first run of the new version.

## What this replaces

- `chat-log-store.ts`: the jsonl store, the in-memory maps, `page()` over the whole chat, sync `appendFileSync` and `fsync`.
- `chat-registry.ts`: persistence, compaction and the 2× rewrite.
- The search catch-up and its version rebuild.
- The host's sparse history index and local-history reads that the server can answer.
- Orphaned files: `tool-calls.jsonl`, `undelivered.jsonl` and `.bak` copies.

## Order

1. The server database: chats, events and search, behind the existing store interface, with migration.
2. Job runs out of the roster.
3. Blobs stored once, and the host outbox.
4. The Manager refactor on top (`2026-12-17` Manager review): the message is recorded before anything slow, the handoff is stored in the record, the roster comes from the host's live state, and server sweeps become events.
