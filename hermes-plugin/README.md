# hermes-appwrite-backup

Backs up every Hermes session — full transcript, per-message rows, and file
artifacts — to a self-hosted [Appwrite](https://appwrite.io) instance. Chats can be
retraced at will from any device: the exported JSONL is stored gzip-compressed in
Storage, every message is mirrored into a full-text-searchable table, and every file
Hermes wrote or edited is archived as its own object.

Companion to **pi-appwrite-backup**: identical table/column layout, so one dashboard
can `UNION` the `pi` and `hermes` databases into a cross-agent archive.

## What gets stored (Appwrite side)

| Resource | Contents |
|---|---|
| Database `hermes` → table `sessions` | One row per session: title, model, cwd, counts, token usage, cost, end reason, sha256, gz size, pointer to the transcript file |
| Database `hermes` → table `messages` | One row per message (user/assistant/tool results, tool calls summarized) with a `fulltext` index on the text — searchable archive |
| Database `hermes` → table `artifacts` | One row per file Hermes wrote/edited: path, op, size, sha256, pointer to the stored file |
| Bucket `hermes-sessions` | `<sessionId>.jsonl.gz` (revisions as `…-rN`, last 3 kept) |
| Bucket `hermes-artifacts` | `<sha256>.<ext>` content-addressed artifact files (current disk content when available, else transcript reconstruction) |

All rows/buckets get `read("users")` permissions; the plugin writes with a secret API
key which bypasses permissions anyway.

Local files: `~/.hermes/appwrite-backup.json` (config) and
`~/.hermes/appwrite-backup-state.json` (device id + per-session sha so unchanged
sessions are skipped). The API key is read from **env `APPWRITE_API_KEY`** (falls back
to config `apiKey` if the env var is unset).

## Setup

1. In Appwrite Console, create a **secret API key** for your project with `database`,
   `tables.rows`, and `files` scopes (or full access for simplicity).
2. `export APPWRITE_API_KEY=***` — put it in `~/.hermes/.env` so the gateway sees it.
3. `cp config.example.json ~/.hermes/appwrite-backup.json` and fill in endpoint + projectId.
4. From this directory: `python3 setup.py` — idempotent; creates database, tables,
   columns, indexes, buckets. Add `--backfill` to sync all existing sessions in one go.
5. `hermes plugins enable hermes-appwrite-backup` and restart the gateway.

No third-party dependencies — Python stdlib only (urllib, sqlite3, gzip).

## Usage

- Automatic (lifetime): a session syncs when Hermes finalizes it (`on_session_finalize`), when you
  `/new` or `/reset` it (`on_session_reset` archives the outgoing identity), and before
  deletion (`on_session_delete` — the archive outlives the local rows).
- Automatic (idle): `idleCheckpointMinutes` (default 10, `0` = off) — after a session goes
  that long without a new turn, a background timer checks Hermes' `sessions_change_journal`
  for writes since the last sync and, if any, runs a full sync. The per-turn hook only
  re-arms the timer; no network work happens on the hot path.
- `/backup-now` — sync the current session right now (`/backup` is a built-in Hermes
  command, hence the name).
- `/backup-all` — backfill every local session (unchanged ones skipped).
- `/backup-search <query>` — full-text search across all synced messages.
- `/backup-status` — config summary + 5 most recent synced sessions.

## How Hermes decides a session "ended"

Unlike Pi (one JSONL file per chat, `session_shutdown` on exit), Hermes sessions are
long-lived rows in `state.db`. The lifecycle boundaries the plugin uses:

| Event | Meaning |
|---|---|
| `on_session_finalize` | CLI/gateway tears down an active session identity (e.g. `ws_orphan_reap` when the client disconnects) |
| `on_session_reset` | `/new` or `/reset` moves to a new identity — the old one is archived |
| `on_session_delete` | deliberate delete/archive — synced first so the backup survives |

`on_session_end` is deliberately **not** used: it is turn-scoped (fires after every run),
not a lifetime boundary. Process termination cannot guarantee hook delivery, so
`/backup-now` and `/backup-all` exist as manual catch-up; both are sha-idempotent.

## Reconstructing a chat

```bash
# download from Appwrite (console or CLI) and gunzip:
curl -H "X-Appwrite-Project: <proj>" -H "X-Appwrite-Key: $APPWRITE_API_KEY" \
  <endpoint>/v1/storage/buckets/hermes-sessions/files/<fileId>/download > s.jsonl.gz
gunzip -c s.jsonl.gz   # full A→Z transcript: header + one JSON line per message
```

The JSONL is the plugin's own export (Hermes' source of truth is SQLite, not files), so
it is an archive/reference format, not a drop-in resume file. The `messages` table rows
give you `sessionId` + `entryId` to jump to exact context, and `artifacts` rows point at
the actual files that were produced.

## Notes / limits

- Message `text` is clipped at `maxTextChars` (16 000 — Appwrite `mediumtext` ceiling) in
  the searchable copy; the **gzipped transcript is always complete**, nothing is lost.
- Artifacts > `maxArtifactBytes` (2 MB) and anything in `ignoreDirs` are skipped.
  Artifacts are derived from `write_file`/`patch` tool calls; files created by other
  means (e.g. `terminal` redirects) are not detected.
- If a patched file is no longer on disk and transcript reconstruction is ambiguous, the
  best-known content is stored and the fallback is recorded in `source`.
- Multi-device: each device has its own `deviceId`; `sessions` is unique on `sessionId`,
  so two devices syncing the same session id overwrite (last writer wins).
