# pi-appwrite-backup

Backs up every Pi session — full transcript, per-message rows, and file artifacts — to a
self-hosted [Appwrite](https://appwrite.io) instance. Chats can be reconstructed at will:
the original JSONL is stored gzip-compressed in Storage and can be dropped straight back
into `~/.pi/agent/sessions/`.

## What gets stored (Appwrite side)

| Resource | Contents |
|---|---|
| Database `pi` → table `sessions` | One row per session/device: counts, models, token usage, cost, sha256, gz size, pointer to the transcript file |
| Database `pi` → table `messages` | One row per transcript entry (user/assistant/tool results, model changes…) with a `fulltext` index on the text — searchable archive |
| Database `pi` → table `artifacts` | One row per file Pi wrote/edited plus `browser_screenshot` captures (path, op, size, sha256, pointer to the stored file) |
| Bucket `pi-sessions` | `<sessionId>.jsonl.gz` (revisions as `…-rN`, last 3 kept) — the exact local file, byte-for-byte |
| Bucket `pi-artifacts` | `<sha256>.<ext>` content-addressed artifact files (current disk content when available, else transcript reconstruction) |

All rows/buckets get `read("users")` permissions; the extension writes with a secret API
key which bypasses permissions anyway.

Local state: `~/.pi/agent/appwrite-backup-state.json` (device id + per-session sha so
unchanged sessions are skipped). Config: `~/.pi/agent/appwrite-backup.json`.

## Setup

1. In Appwrite Console, create a **secret API key** for your project with scopes:
   `database`, `database:tables`, `tables.columns`, `tables.rows`, `files` (or just use
   full-access key for simplicity). Copy endpoint, project ID, key.
2. `cp config.example.json ~/.pi/agent/appwrite-backup.json` and fill it in (`chmod 600`).
3. `npm install` in this directory (already done if pi loaded it).
4. `node setup.mjs` — idempotent; creates database, tables, columns, indexes, buckets.
   Add `--backfill` to also sync all existing local sessions in one go.
5. Restart pi.

## Usage

- Automatic: every session syncs on `session_shutdown` (exit / `/new` / resume switch).
- `/backup` — sync the current session right now.
- `/backup-all` — backfill every local session file (unchanged ones skipped).
- `/backup-search <query>` — full-text search across all synced messages.
- `/backup-status` — config summary + 5 most recent synced sessions with token/cost stats.

## Reconstructing a chat

```bash
# list/download from Appwrite (console or CLI), gunzip into the sessions dir:
appwrite storage get-file --bucket-id pi-sessions --file-id <sid>.jsonl.gz > s.jsonl.gz
gunzip -c s.jsonl.gz > ~/.pi/agent/sessions/--<cwd-slug>/<name>_<sid>.jsonl
```

Then `pi --resume` (or `/resume`) shows it like any local session. The `sessions` table
row tells you the original cwd/slug. Search hits in `messages` give you `sessionId` +
`entryId` to jump to exact context.

## Notes / limits

- Appwrite row limit is 64 KB inline; message text is clipped at `maxTextChars`
  (100k) in the `messages` table — the **gzipped transcript is always complete**, so
  nothing is lost, only the searchable copy is bounded.
- Artifacts > `maxArtifactBytes` (2 MB) and anything in `ignoreDirs` are skipped.
- If a file was edited but no longer on disk and transcript reconstruction is ambiguous,
  the artifact row is marked and the best-known content is stored.
- Multi-device: each device has its own `deviceId`; the `sessions` table is unique on
  `sessionId`, so two devices syncing the same session id overwrite (last writer wins).
