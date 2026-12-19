# Stage 1: one SQLite database per account

Implements stage 1 of `2026-12-17-storage-for-years.md`. Nothing is deleted or expired.

## Facts

- `seq` is unique per chat, and a branch is an attribute of an entry. Today's `trackFilter` picks a track as "branch in the lineage, and seq ≤ that branch's bound". So the primary key is `(chat_id, seq)`, and a different event arriving at the same seq is still a conflict.
- `MAX_EVENTS_PER_CHAT = 50_000` silently drops the oldest events from memory. That cap goes away.
- Measured with Node 24:
  - a 50-row tail of a 300k-row table takes 0.26 ms;
  - a single commit takes 0.07 ms (WAL, `synchronous=NORMAL`);
  - interleaved batched inserts run at about 8k rows/s;
  - a worker round trip with a 50 KB page takes 0.29 ms.

## Interface

`ChatLogStore` (about 30 methods) and the persistence half of `ChatRegistry` are replaced by three narrow pieces.

- **`RecordStore`** (async).
  - `append(events[]) → Promise<Outcome[]>` resolves only once the commit is durable. It replaces `commit`, `observe` and `makeDurable`. Its resolution `{chatId, throughSeq}` is the acknowledgement the host's outbox (stage 3) trims by.
  - `page({after|before|tail, limit, track})` returns entries, `more`, `through` and `turnEnds`.
  - `latest(chat, {types, limit})`, `since(chat, seq)`, `facts(chat)` and `userMessages(range)` are the other reads. `facts` covers turns, parent, branches, refs and highWater.
  - `warm()` goes. Every `read(chat, -1).filter(type)` caller moves to `latest`.
- **`Roster`** is a SQL-backed view of `chats`. Rows are cached in memory only for open or live chats, in a bounded LRU.
- **`Search`** is `search(text, chatIds?)`.

A later split of old periods into archive files would sit behind `page` and `since`, which route by seq range. Callers would never know.

## Schema

```
chats(chat_id PK, row_json, …generated columns from row_json:
      host_id, folder, status, hidden, pinned, last_updated, last_user_activity, snoozed_until, job_id)
events(chat_id, seq, branch, type, ts, fmt, body, blob_sha, PRIMARY KEY(chat_id, seq)) WITHOUT ROWID
side(chat_id, kind, key, json, PRIMARY KEY(chat_id, kind, key))   -- turns, questions, parent, reach
msg_fts  -- FTS5 trigram, contentless (content='', contentless_delete=1); rowid maps to (chat_id, seq) via msg_key
msg_key(rowid INTEGER PK, chat_id, seq, role, ts)                 -- no text: the text lives once, in events.body
chats_fts(name, preview, status_summary)
```

- The roster columns are generated from `row_json` and indexed. There is one source and nothing to keep in step.
- Message text is stored once. Search indexes it without keeping a second copy, and snippets are cut from `events.body`.

Every statement has a key range or a `LIMIT`. Section totals are counted with a cap (`COUNT` over `LIMIT 10001`, shown as "10,000+"), so there are no maintained counters to drift. Snooze is `snoozed_until > :now` in the query, with no sweep.

## Threads

- **One writer worker** owns the write connection. It drains whatever has queued into one transaction, with one fsync per batch. The writer is either busy or idle, so there is no timer. It runs `wal_checkpoint(PASSIVE)` after batches, and `journal_size_limit` bounds the WAL.
- **Two or three reader workers** hold read-only connections. They return pre-serialised JSON that HTTP sends as is.
- **The main thread** only coordinates.
- A failed write rejects the promise loudly.

## Memory

Each live chat keeps a tail of up to 200 events, plus its open requests and turn state. The roster keeps an LRU of about 500 rows. A slow or reconnecting surface catches up with `since(seq)` by cursor. A surface whose socket buffer passes a fixed bound is dropped and reconnects.

## Durability, thresholds, evolution

- **Order:** the blob is stored, then the event is committed with fsync, then `append` resolves (the ack), then the host trims. Crash tests kill the writer between each step.
- **One body threshold: 64 KB.** At or above it, the body becomes `{$blob: sha256, bytes, mime, preview}`. Stage 1 keeps the existing blob directory.
- **FTS covers today's index exactly:** user and assistant `chat.message` text, whitespace collapsed, capped at 20,000 characters, trigram tokenizer. It adds name, preview and status summary in `chats_fts`. Triggers inside the append transaction keep it current, so there is no catch-up pass.
- **Schema changes:** `PRAGMA user_version` plus ordered migrations. A migration may add tables, columns and indexes, and may run bounded batched backfills in the writer. It may never rewrite a whole table on a live database. `events.fmt` versions each event, and old events are upgraded on read without being rewritten.

## Migration

1. A worker at startup streams each chat file into `events`, `side` and the FTS, with progress saved per chat so it can resume. The roster comes from `chat-index.jsonl`. The old search database is not copied. The old store keeps serving throughout. Settings → Server shows "Migrating records · N of M chats".
2. **Catch-up:** each file's imported byte offset is recorded, and files that grew are re-read until a pass finds nothing. Then writes pause for a moment and the switch happens in one step.
3. **Verify:** per-chat event count and highest seq, content-hash spot checks, and `PRAGMA integrity_check`. Any mismatch leaves the old store serving and says so.
4. **Rollback:** the old files stay untouched. A small export tool writes post-cutover events back to jsonl.

Expected time on the live data (1.8 GB of jsonl, 2.1M events) is 10–20 minutes.

## Backup

A scheduled online backup of the database runs into a snapshot directory, followed by `integrity_check`. Blobs are immutable, so only new ones are copied. The manifest names the database snapshot and the blob high-water mark. The restore test restores into a temp directory, boots the server and reads a page.

## Code

Deleted, about 2,050 lines:

| File                                   | Lines     |
| -------------------------------------- | --------- |
| `chat-log-store.ts`                    | 1,132     |
| `chat-search-index.ts`                 | 285       |
| Persistence half of `chat-registry.ts` | about 350 |
| `message-count-backfill.ts`            | 30        |
| `chat-record-import.ts`                | 82        |
| `chat-section-watch.ts`                | 64        |
| In-memory filtering in `chat-query.ts` | about 120 |

Added, about 1,900 lines:

| Part                                        | Lines     |
| ------------------------------------------- | --------- |
| `db/` (schema, migrations, writer, readers) | about 500 |
| `record-store`                              | about 350 |
| `roster`                                    | about 350 |
| `search`                                    | about 120 |
| Migration                                   | about 400 |
| Backup                                      | about 150 |

The added lines are mostly the migration and backup, which do not exist today. No file is over 400 lines. `chat-routes.ts` is split by area wherever it is touched.

## Tests

- **Unit:** append outcomes, track ranges, FTS triggers, `fmt` upgrades.
- **Integration:** the existing route tests run against the new store. Crash tests cover each durability step. Migration tests cover resume, growth during import, verification failure and rollback.
- **Scale:** synthetic data at 1000x. p99 for page, peek, roster and search stays bounded, and RSS stays flat.
- **Query plans:** `EXPLAIN QUERY PLAN` runs on every prepared statement and fails on a table `SCAN`.

## Steps

1. Schema, migrations, and the writer and reader workers.
2. In parallel once step 1 is done: (a) `RecordStore` and `Roster`, (b) `Search`, (c) the migration worker, (d) backup and restore.
3. Callers move to the new interface, file by file, in parallel.
4. Scale, query-plan and crash tests.
5. Old code is deleted after the live import verifies.
