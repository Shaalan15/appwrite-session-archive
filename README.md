# appwrite-session-archive

Cross-agent chat archive: [Pi](https://github.com/badlogic/pi-mono) and [Hermes](https://github.com/NousResearch/hermes-agent) sessions — full transcripts, searchable messages, and produced files — mirrored into one self-hosted [Appwrite](https://appwrite.io) project, with a fast web dashboard on top.

```
pi-extension/     Pi coding-agent extension (TypeScript + node-appwrite)  → DB `pi`
hermes-plugin/    Hermes Agent plugin (stdlib Python, zero deps)         → DB `hermes`
dashboard/        your-domain (see setup below) SPA (Vite + Preact, ~15 KB gz)
```

Both agents write the **same table/bucket schema** (sessions / messages / artifacts + gzipped transcripts + content-addressed artifact files), so the dashboard UNIONs them into one archive. Sync is strictly session-end + manual commands; cross-device is browse/search only.

| Component | Triggers | Commands |
|---|---|---|
| Pi extension | `session_shutdown` | `/backup` `/backup-all` `/backup-search` `/backup-status` |
| Hermes plugin | `on_session_finalize` / `on_session_reset` / `on_session_delete` | `/backup-now` `/backup-all` `/backup-search` `/backup-status` |

## Setup
See each component's README. Shared prerequisites: an Appwrite ≥2.6 instance, a secret API key (`database` + `files` scopes), and `APPWRITE_API_KEY` in the environment. The dashboard authenticates with a dedicated Appwrite user (cookie sessions) — tables stay `read("users")`, nothing is public except per-session share links minted through the `share/` resolver function (see `dashboard/README.md`).

## Notes
- Appwrite 2.6–2.8 TablesDB REST quirks (bulk-upsert verb, expanded query form, `equal` not `eq`, id length caps) are documented in the component READMEs — they cost real debugging time.
- Before publishing this repo publicly: replace the instance URL / project id in the dashboard `src/config.ts` and example configs with placeholders.
