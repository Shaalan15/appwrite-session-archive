#!/usr/bin/env python3
"""setup.py — one-time provisioning of the Appwrite schema for hermes-appwrite-backup.

    python3 setup.py              # create database, tables, columns, indexes, buckets
    python3 setup.py --backfill   # also sync every existing Hermes session afterwards

Idempotent: re-running skips resources that already exist.
Requires ~/.hermes/appwrite-backup.json (endpoint, projectId) and env APPWRITE_API_KEY
(or config "apiKey"). Stdlib only.
"""

import sys
import time

import backup_core as core

SCHEMA = {
    "sessions": {
        "name": "Hermes sessions (metadata + analytics)",
        "columns": [
            ("varchar", "sessionId", {"size": 96}),
            ("varchar", "deviceId", {"size": 64}),
            ("varchar", "hostname", {"size": 128}),
            ("varchar", "cwd", {"size": 512}),
            ("varchar", "slug", {"size": 128}),
            ("varchar", "title", {"size": 512}),
            ("datetime", "startedAt", {}),
            ("datetime", "endedAt", {}),
            ("varchar", "endReason", {"size": 64}),
            ("datetime", "lastSyncAt", {}),
            ("integer", "entryCount", {}),
            ("integer", "messageCount", {}),
            ("integer", "toolCallCount", {}),
            ("varchar", "models", {"size": 512}),
            ("varchar", "providers", {"size": 256}),
            ("bigint", "totalInput", {}),
            ("bigint", "totalOutput", {}),
            ("bigint", "cacheRead", {}),
            ("bigint", "cacheWrite", {}),
            ("float", "totalCost", {}),
            ("bigint", "apiCallCount", {}),
            ("float", "durationMin", {}),
            ("integer", "sizeBytes", {}),
            ("integer", "gzSizeBytes", {}),
            ("varchar", "sha256", {"size": 64}),
            ("varchar", "fileId", {"size": 64}),
            ("integer", "revision", {}),
        ],
        "indexes": [
            ("unique", "u_sessions_sessionId", ["sessionId"]),
            ("key", "k_sessions_device", ["deviceId"]),
            ("key", "k_sessions_lastSync", ["lastSyncAt"]),
            ("key", "k_sessions_started", ["startedAt"]),
        ],
    },
    "messages": {
        "name": "Hermes session entries (full-text searchable)",
        "columns": [
            ("varchar", "sessionId", {"size": 96}),
            ("varchar", "entryId", {"size": 64}),
            ("varchar", "parentId", {"size": 32}),
            ("varchar", "type", {"size": 32}),
            ("varchar", "role", {"size": 32}),
            ("varchar", "toolName", {"size": 64}),
            ("mediumtext", "text", {}),
            ("datetime", "timestamp", {}),
            ("varchar", "model", {"size": 128}),
            ("integer", "inputTokens", {}),
            ("integer", "outputTokens", {}),
            ("float", "costTotal", {}),
            ("boolean", "hasImage", {}),
        ],
        "indexes": [
            ("key", "k_messages_session", ["sessionId"]),
            ("key", "k_messages_role", ["role"]),
            ("key", "k_messages_tool", ["toolName"]),
            ("key", "k_messages_time", ["timestamp"]),
            ("fulltext", "f_messages_text", ["text"]),
        ],
    },
    "media": {
        "name": "Hermes session media (pasted images/audio/files)",
        "columns": [
            ("varchar", "sessionId", {"size": 96}),
            ("varchar", "entryId", {"size": 64}),
            ("varchar", "kind", {"size": 16}),
            ("varchar", "name", {"size": 256}),
            ("varchar", "mime", {"size": 64}),
            ("integer", "sizeBytes", {}),
            ("varchar", "sha256", {"size": 64}),
            ("varchar", "fileId", {"size": 64}),
            ("datetime", "timestamp", {}),
        ],
        "indexes": [
            ("key", "k_media_session", ["sessionId"]),
            ("key", "k_media_entry", ["entryId"]),
            ("key", "k_media_sha", ["sha256"]),
        ],
    },
    "artifacts": {
        "name": "Hermes session artifacts (files written/edited)",
        "columns": [
            ("varchar", "sessionId", {"size": 96}),
            ("varchar", "path", {"size": 768}),
            ("varchar", "op", {"size": 16}),
            ("varchar", "source", {"size": 16}),
            ("integer", "sizeBytes", {}),
            ("varchar", "sha256", {"size": 64}),
            ("varchar", "fileId", {"size": 64}),
            ("datetime", "timestamp", {}),
        ],
        "indexes": [
            ("key", "k_artifacts_session", ["sessionId"]),
            ("key", "k_artifacts_path", ["path"]),
            ("key", "k_artifacts_sha", ["sha256"]),
        ],
    },
}

COL_ROUTES = {
    "varchar": ("columns/varchar", lambda o: {"key": None, "size": o.get("size", 64)}),
    "mediumtext": ("columns/mediumtext", lambda o: {"key": None}),
    "integer": ("columns/integer", lambda o: {"key": None}),
    "bigint": ("columns/bigint", lambda o: {"key": None}),
    "float": ("columns/float", lambda o: {"key": None}),
    "datetime": ("columns/datetime", lambda o: {"key": None}),
    "boolean": ("columns/boolean", lambda o: {"key": None}),
}

PERMS = ['read("users")']


def attempt(label, fn):
    try:
        fn()
        print(f"  + {label}")
        return True
    except core.AppwriteError as e:
        if core.is_conflict(e):
            print(f"  = {label} (exists)")
            return False
        print(f"  ! {label}: {e}")
        raise


def wait_ready(ap, db, table, field, expected):
    for _ in range(120):
        t = ap.get_table(db, table)
        have = len(t.get(field) or [])
        if t.get("enabled") and have >= expected:
            return
        time.sleep(0.5)
    raise RuntimeError(f"timed out waiting for {field} of {table}")


def main():
    cfg = core.load_config()
    ap = core.make_client(cfg)
    db = cfg["dbId"]
    print(f"Appwrite {cfg['endpoint']} project {cfg['projectId']} db {db}")

    print("\nBuckets:")
    attempt(f"bucket {cfg['bSessions']}", lambda: ap._request("POST", "/storage/buckets", {
        "bucketId": cfg["bSessions"], "name": "Hermes session transcripts", "permissions": PERMS,
        "fileSecurity": False, "enabled": True, "maximumFileSize": 30_000_000,
        "allowedFileExtensions": ["gz"], "compression": "gzip", "encryption": True,
    }))
    attempt(f"bucket {cfg['bArtifacts']}", lambda: ap._request("POST", "/storage/buckets", {
        "bucketId": cfg["bArtifacts"], "name": "Hermes session artifacts", "permissions": PERMS,
        "fileSecurity": False, "enabled": True, "maximumFileSize": 30_000_000, "encryption": True,
    }))
    attempt(f"bucket {cfg['bMedia']}", lambda: ap._request("POST", "/storage/buckets", {
        "bucketId": cfg["bMedia"], "name": "Hermes session media (pasted)", "permissions": PERMS,
        "fileSecurity": False, "enabled": True, "maximumFileSize": 30_000_000, "encryption": True,
    }))

    print("\nDatabase:")
    attempt(f"database {db}", lambda: ap._request("POST", "/tablesdb", {"databaseId": db, "name": "Hermes Backups"}))

    for table_id, spec in SCHEMA.items():
        print(f"\nTable {table_id}:")
        attempt(f"table {table_id}", lambda: ap._request("POST", f"/tablesdb/{db}/tables", {
            "tableId": table_id, "name": spec["name"], "permissions": PERMS, "rowSecurity": False,
        }))
        for kind, key, opts in spec["columns"]:
            route, mk = COL_ROUTES[kind]
            body = {"key": key, "required": False}
            body.update({k: v for k, v in opts.items() if k == "size"})
            attempt(f"column {key} ({kind})", lambda r=route, b=body: ap._request("POST", f"/tablesdb/{db}/tables/{table_id}/{r}", b))
        wait_ready(ap, db, table_id, "columns", len(spec["columns"]))
        for itype, ikey, cols in spec["indexes"]:
            attempt(f"index {ikey} ({itype})", lambda: ap._request("POST", f"/tablesdb/{db}/tables/{table_id}/indexes", {
                "key": ikey, "type": itype, "columns": cols,
            }))
        wait_ready(ap, db, table_id, "indexes", len(spec["indexes"]))

    print("\nSchema ready.")

    if "--backfill" in sys.argv:
        print("\nBackfilling Hermes sessions…")
        res = core.backfill_all(progress=lambda i, n, sid, r: (
            print(f"  [{i}/{n}] {r['status']} {sid[:28]}{r.get('error', '') and ': ' + r['error']}")
            if (i % 10 == 0 or r["status"] == "failed") else None))
        print(f"\nBackfill: {res['synced']} synced, {res['unchanged']} unchanged, {res['failed']} failed (of {res['total']})")

    print("\nDone. Enable the plugin (hermes plugins enable hermes-appwrite-backup) and restart the gateway.")


if __name__ == "__main__":
    main()
