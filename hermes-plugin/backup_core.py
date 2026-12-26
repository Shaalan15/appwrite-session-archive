"""backup_core.py — Appwrite backup logic for Hermes sessions (stdlib only).

Mirrors the design of pi-appwrite-backup (same table/column layout, same
versioned-file revision scheme) so a single dashboard can UNION `pi` and
`hermes` databases:

  - state.db is the source of truth; each session is exported to JSONL,
    gzipped, and uploaded byte-reconstructable to Storage.
  - TablesDB mirrors session metadata, per-message rows (full-text
    searchable), and artifact rows (files Hermes wrote/edited).
  - API key comes from env APPWRITE_API_KEY first, config `apiKey` fallback.

Importable standalone (setup.py / backfill CLI) and from the Hermes plugin.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import sqlite3
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

# --------------------------------------------------------------------------
# Paths & config
# --------------------------------------------------------------------------

def hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or (Path.home() / ".hermes"))

def config_path() -> Path:
    return hermes_home() / "appwrite-backup.json"

def state_path() -> Path:
    return hermes_home() / "appwrite-backup-state.json"

def db_path() -> Path:
    return hermes_home() / "state.db"

DEFAULTS = {
    "enabled": True,
    "dbId": "hermes",
    "tSessions": "sessions",
    "tMessages": "messages",
    "tArtifacts": "artifacts",
    "tMedia": "media",
    "bSessions": "hermes-sessions",
    "bArtifacts": "hermes-artifacts",
    "bMedia": "hermes-media",
    "keepRevisions": 3,
    "idleCheckpointMinutes": 10,   # 0 = off; per-session idle auto-sync
    "maxTextChars": 16000,        # Appwrite mediumtext column ceiling
    "maxArtifactBytes": 2 * 1024 * 1024,
    "maxMediaBytes": 10 * 1024 * 1024,
    "ignoreDirs": ["node_modules", ".git", "dist", "build", ".next", ".venv",
                   "__pycache__", ".cache", ".turbo", "coverage"],
}


class ConfigError(RuntimeError):
    pass


def load_config() -> dict:
    p = config_path()
    if not p.exists():
        raise ConfigError(f"config missing: create {p} (see plugin config.example.json)")
    raw = json.loads(p.read_text())
    for k in ("endpoint", "projectId"):
        if not raw.get(k):
            raise ConfigError(f"config invalid: {p} missing \"{k}\"")
    key = os.environ.get("APPWRITE_API_KEY") or raw.get("apiKey")
    if not key:
        raise ConfigError("no API key: set env APPWRITE_API_KEY or config \"apiKey\"")
    cfg = {**DEFAULTS, **raw, "apiKey": key}
    return cfg


def load_state() -> dict:
    try:
        s = json.loads(state_path().read_text())
        assert isinstance(s, dict)
    except Exception:
        s = {}
    if not s.get("deviceId"):
        s["deviceId"] = str(uuid.uuid4())
        save_state(s)
    s.setdefault("sessions", {})
    return s


def save_state(state: dict) -> None:
    p = state_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, indent=1))
    os.replace(tmp, p)


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------

def sha_hex(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def iso(ts) -> str | None:
    if ts is None:
        return None
    try:
        return datetime.fromtimestamp(float(ts), tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except Exception:
        return None


def clip(s, n):
    if isinstance(s, str) and len(s) > n:
        return s[:n] + "\n…[truncated]"
    return s if isinstance(s, str) else ("" if s is None else str(s))


def jdump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


# --------------------------------------------------------------------------
# Appwrite REST client (stdlib only)
# --------------------------------------------------------------------------

class AppwriteError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message


def is_conflict(e: Exception) -> bool:
    return isinstance(e, AppwriteError) and (e.code == 409 or "already exists" in e.message.lower() or "duplicate" in e.message.lower())


class Appwrite:
    def __init__(self, endpoint: str, project: str, key: str, timeout: int = 60):
        self.endpoint = endpoint.rstrip("/") + "/v1" if not endpoint.rstrip("/").endswith("/v1") else endpoint.rstrip("/")
        self.project = project
        self.key = key
        self.timeout = timeout

    def _request(self, method: str, path: str, body=None, params=None, raw_body: bytes | None = None, content_type: str | None = None) -> dict:
        url = self.endpoint + path
        if params:
            url += "?" + urllib.parse.urlencode(params, doseq=True)
        data = None
        headers = {
            "X-Appwrite-Project": self.project,
            "X-Appwrite-Key": self.key,
            "X-Appwrite-Mode": "server",
        }
        if raw_body is not None:
            data = raw_body
            headers["Content-Type"] = content_type
        elif body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                payload = r.read()
                return json.loads(payload) if payload else {}
        except urllib.error.HTTPError as e:
            try:
                err = json.loads(e.read())
                raise AppwriteError(e.code, err.get("message", str(e))) from None
            except AppwriteError:
                raise
            except Exception:
                raise AppwriteError(e.code, str(e)) from None

    # -- tables -------------------------------------------------------------
    def get_table(self, db, table):
        return self._request("GET", f"/tablesdb/{db}/tables/{table}")

    def upsert_row(self, db, table, row_id, data):
        return self._request("PUT", f"/tablesdb/{db}/tables/{table}/rows/{row_id}", {"data": data})

    def upsert_rows(self, db, table, rows):
        # PUT is bulk-upsert; POST /rows is create-only (409s on existing ids)
        return self._request("PUT", f"/tablesdb/{db}/tables/{table}/rows", {"rows": rows})

    def list_rows(self, db, table, queries):
        # Appwrite 2.6 TablesDB REST wants expanded form per item. SDK shape:
        #   {method, attribute?, values?}  — limit/offset take values only,
        #   orderAsc/orderDesc take attribute only, eq/search take both.
        expanded = []
        for q in queries:
            if "method" in q:
                expanded.append(q)
                continue
            (k, v), = q.items()
            if k in ("limit", "offset"):
                expanded.append({"method": k, "values": [v]})
            elif k in ("orderAsc", "orderDesc"):
                expanded.append({"method": k, "attribute": v})
            else:
                expanded.append({"method": k, "values": v if isinstance(v, list) else [v]})
        return self._request("GET", f"/tablesdb/{db}/tables/{table}/rows",
                             params={"queries[]": [jdump(q) for q in expanded]})

    # -- storage ------------------------------------------------------------
    def create_file(self, bucket, file_id, name, blob: bytes):
        boundary = "----hermesbackup" + uuid.uuid4().hex
        parts = []
        def field(n, v):
            parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{n}\"\r\n\r\n{v}\r\n".encode())
        field("bucketId", bucket)
        field("fileId", file_id)
        field("permissions[]", 'read("users")')
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/gzip\r\n\r\n".encode()
            + blob + b"\r\n"
        )
        parts.append(f"--{boundary}--\r\n".encode())
        body = b"".join(parts)
        return self._request("POST", f"/storage/buckets/{bucket}/files",
                             raw_body=body, content_type=f"multipart/form-data; boundary={boundary}")

    def delete_file(self, bucket, file_id):
        return self._request("DELETE", f"/storage/buckets/{bucket}/files/{file_id}")

    def download_file(self, bucket, file_id) -> bytes:
        url = f"{self.endpoint}/storage/buckets/{bucket}/files/{file_id}/download"
        req = urllib.request.Request(url, headers={
            "X-Appwrite-Project": self.project,
            "X-Appwrite-Key": self.key,
            "X-Appwrite-Mode": "server",
        })
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return r.read()


def make_client(cfg: dict) -> Appwrite:
    return Appwrite(cfg["endpoint"], cfg["projectId"], cfg["apiKey"])


# --------------------------------------------------------------------------
# SQLite snapshot + export
# --------------------------------------------------------------------------

def snapshot_db() -> tuple[str, sqlite3.Connection]:
    """Consistent read-only copy of state.db (safe against live WAL writes)."""
    src = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True)
    tmp = tempfile.NamedTemporaryFile(prefix="hermes-bk-", suffix=".db", delete=False)
    tmp.close()
    dst = sqlite3.connect(tmp.name)
    try:
        src.backup(dst)
    finally:
        src.close()
    dst.row_factory = sqlite3.Row
    return tmp.name, dst


def _tool_calls_of(row) -> list:
    raw = row["tool_calls"]
    if not raw:
        return []
    try:
        v = json.loads(raw)
        return v if isinstance(v, list) else []
    except Exception:
        return []


def message_text(row, max_chars: int) -> str:
    role = row["role"] or ""
    content = row["content"] or ""
    if role == "assistant":
        calls = _tool_calls_of(row)
        parts = [content] if content else []
        for c in calls:
            fn = (c.get("function") or {})
            parts.append(f"[toolCall {fn.get('name', '?')}] {clip(fn.get('arguments', ''), 2000)}")
        text = "\n".join(parts)
    elif role == "tool":
        text = f"[toolResult {row['tool_name'] or '?'}] {content}"
    else:
        text = content
    return clip(text, max_chars)


def export_session(conn: sqlite3.Connection, sid: str, cfg: dict):
    """Return (jsonl_bytes, session_row_dict, message_rows, artifact_plan)."""
    srow = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
    if srow is None:
        raise KeyError(f"session not found: {sid}")
    msgs = conn.execute(
        "SELECT * FROM messages WHERE session_id = ? ORDER BY id", (sid,)
    ).fetchall()

    lines = []
    header = {
        "type": "session", "id": sid, "source": "hermes",
        "title": srow["title"], "model": srow["model"], "cwd": srow["cwd"],
        "platform": srow["source"], "startedAt": iso(srow["started_at"]),
        "endedAt": iso(srow["ended_at"]), "endReason": srow["end_reason"],
        "messageCount": srow["message_count"], "toolCallCount": srow["tool_call_count"],
        "usage": {"input": srow["input_tokens"], "output": srow["output_tokens"],
                  "cacheRead": srow["cache_read_tokens"], "cacheWrite": srow["cache_write_tokens"],
                  "reasoning": srow["reasoning_tokens"]},
    }
    lines.append(jdump(header))

    msg_rows = []
    for m in msgs:
        entry_id = m["message_uid"] or str(m["id"])
        body = {
            "type": "message", "id": entry_id, "role": m["role"],
            "content": m["content"], "toolName": m["tool_name"],
            "toolCalls": _tool_calls_of(m) or None,
            "timestamp": iso(m["timestamp"]), "tokenCount": m["token_count"],
            "finishReason": m["finish_reason"],
        }
        body = {k: v for k, v in body.items() if v is not None}
        lines.append(jdump(body))
        text = message_text(m, cfg["maxTextChars"])
        has_img = ("MEDIA:" in text) or ("data:image" in text)
        msg_rows.append({
            "sessionId": sid[:96], "entryId": entry_id[:64], "parentId": None,
            "type": "message", "role": (m["role"] or "")[:32] or None,
            "toolName": (m["tool_name"] or "")[:64] or None,
            "text": text, "timestamp": iso(m["timestamp"]) or header["startedAt"],
            "model": srow["model"],
            "inputTokens": None,
            "outputTokens": m["token_count"] if m["role"] == "assistant" else None,
            "costTotal": None, "hasImage": has_img,
        })
    jsonl = ("\n".join(lines) + "\n").encode("utf-8")

    sess_row = {
        "sessionId": sid[:96], "deviceId": None, "hostname": os.uname().nodename,
        "cwd": clip(srow["cwd"] or "", 512), "slug": (srow["source"] or "")[:128],
        "startedAt": header["startedAt"], "lastSyncAt": None,  # filled by caller
        "entryCount": len(msgs) + 1, "messageCount": srow["message_count"],
        "toolCallCount": srow["tool_call_count"],
        "models": (srow["model"] or "")[:512],
        "providers": (srow["billing_provider"] or "local")[:256],
        "totalInput": srow["input_tokens"], "totalOutput": srow["output_tokens"],
        "cacheRead": srow["cache_read_tokens"], "cacheWrite": srow["cache_write_tokens"],
        "totalCost": srow["actual_cost_usd"] if srow["actual_cost_usd"] is not None else (srow["estimated_cost_usd"] or 0),
        "apiCallCount": srow["api_call_count"],
        "durationMin": (round(max(0.0, ((srow["ended_at"] or srow["last_activity_at"] or srow["started_at"]) - srow["started_at"]) / 60.0), 1)
                        if srow["started_at"] else None),
        "sizeBytes": len(jsonl), "gzSizeBytes": None, "sha256": None,
        "fileId": None, "revision": None,
        "title": clip(srow["title"] or "", 512),
        "endReason": (srow["end_reason"] or "")[:64] or None,
        "endedAt": header["endedAt"],
    }
    return jsonl, sess_row, msg_rows, plan_artifacts(msgs, srow["cwd"] or "/", cfg)


def plan_artifacts(msgs, cwd: str, cfg: dict) -> dict:
    """Files Hermes wrote/edited, in transcript order. path -> {op, transcript, broken, ts}."""
    plan: dict[str, dict] = {}
    ignored = lambda p: any(seg in cfg["ignoreDirs"] for seg in Path(p).parts)

    def abspath(p: str) -> str:
        return str(Path(p) if os.path.isabs(p) else Path(cwd) / p)

    for m in msgs:
        if m["role"] != "assistant":
            continue
        for c in _tool_calls_of(m):
            fn = c.get("function") or {}
            name, args = fn.get("name"), fn.get("arguments")
            try:
                a = json.loads(args) if isinstance(args, str) else (args or {})
            except Exception:
                continue
            path = a.get("path")
            if not isinstance(path, str) or not path:
                continue
            p = abspath(path)
            if ignored(p):
                continue
            if name == "write_file" and isinstance(a.get("content"), str):
                plan[p] = {"op": "write", "transcript": a["content"], "broken": False, "ts": iso(m["timestamp"])}
            elif name == "patch":
                cur = plan.get(p)
                text = cur["transcript"] if cur else ""
                ok = bool(cur) and not cur["broken"]
                old, new = a.get("old_string"), a.get("new_string")
                if isinstance(old, str) and old in text:
                    text = text.replace(old, new if isinstance(new, str) else "", 1)
                else:
                    ok = False
                plan[p] = {"op": "edit", "transcript": text if ok else (cur["transcript"] if cur else ""),
                           "broken": not ok, "ts": iso(m["timestamp"])}
    return plan


# --------------------------------------------------------------------------
# Media (pasted screenshots, voice messages, files)
# --------------------------------------------------------------------------

MEDIA_EXT = r"(?:png|jpe?g|gif|webp|svg|bmp|m4a|mp3|wav|ogg|opus|flac|mp4|webm|mov|pdf|md|txt|json|html|oui)"
MEDIA_RE = re.compile(r"(?:MEDIA:|@image:|@file:)([^\n]*?\." + MEDIA_EXT + r"|/[^\s]+)", re.IGNORECASE)
DATA_URI_RE = re.compile(r"data:(image/[a-zA-Z+]+);base64,([A-Za-z0-9+/=]{64,})")
_KIND_BY_EXT = {
    "image": {"png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"},
    "audio": {"m4a", "mp3", "wav", "ogg", "opus", "flac"},
    "video": {"mp4", "webm", "mov"},
}
_MIME = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
         "webp": "image/webp", "svg": "image/svg+xml", "m4a": "audio/mp4", "mp3": "audio/mpeg",
         "wav": "audio/wav", "ogg": "audio/ogg", "opus": "audio/opus", "mp4": "video/mp4",
         "webm": "video/webm", "mov": "video/quicktime", "pdf": "application/pdf"}


def media_kind(ext: str) -> str:
    for k, exts in _KIND_BY_EXT.items():
        if ext in exts:
            return k
    return "file"


def plan_media(msgs, cfg: dict):
    """Occurrences of pasted media in messages: [{entryId, name, kind, mime, bytes_fn|bytes, key}]"""
    out = []
    for m in msgs:
        if m["role"] not in ("user", "assistant"):
            continue  # user pastes + assistant MEDIA:/@file: attachments (screenshots, shots)
        entry_id = m["message_uid"] or str(m["id"])
        text = " ".join(filter(None, [m["content"], m["display_metadata"]]))
        for path in MEDIA_RE.findall(text):
            path = path.strip()
            if not path.startswith("/"):
                continue
            ext = path.rsplit(".", 1)[-1].lower() if "." in path else ""
            try:
                st = os.stat(path)
                if not os.path.isfile(st.st_path if hasattr(st, "st_path") else path) or st.st_size > cfg["maxMediaBytes"]:
                    continue
            except OSError:
                continue  # file gone — nothing to archive
            def reader(p=path):
                with open(p, "rb") as f:
                    return f.read()
            out.append({"entryId": entry_id, "name": os.path.basename(path), "kind": media_kind(ext),
                        "mime": _MIME.get(ext, "application/octet-stream"), "bytes_fn": reader,
                        "key": "file:" + path + "#" + str(entry_id)})
        for mime, b64 in DATA_URI_RE.findall(text):
            import base64
            try:
                blob = base64.b64decode(b64)
            except Exception:
                continue
            if len(blob) > cfg["maxMediaBytes"]:
                continue
            ext = mime.split("/", 1)[1].split("+")[0]
            out.append({"entryId": entry_id, "name": f"inline.{ext}", "kind": "image", "mime": mime,
                        "bytes": blob, "key": "data:" + sha_hex(blob)[:16]})
    return out


def sync_media(ap, cfg, state, conn, sid, media_plan, prev):
    """Upload media occurrences + rows. Returns count of new uploads."""
    known = dict((prev or {}).get("media") or {})
    added = 0
    for item in media_plan:
        blob = item.get("bytes") if "bytes" in item else item["bytes_fn"]()
        asha = sha_hex(blob)
        if known.get(item["key"]) == asha:
            continue
        ext = item["name"].rsplit(".", 1)[-1].lower() if "." in item["name"] else "bin"
        fid = ("med-" + asha[:20] + ("." + ext if len(ext) <= 4 else ""))[:36]
        try:
            ap.create_file(cfg["bMedia"], fid, item["name"], blob)
        except AppwriteError as e:
            if not is_conflict(e):
                raise  # conflict = already stored (dedupe across sessions)
        ap.upsert_row(cfg["dbId"], cfg["tMedia"], "me-" + sha_hex((sid + ":" + item["entryId"] + ":" + item["key"]).encode())[:28], {
            "sessionId": sid[:96], "entryId": item["entryId"][:64], "kind": item["kind"],
            "name": item["name"][:256], "mime": item["mime"][:64], "sizeBytes": len(blob),
            "sha256": asha, "fileId": fid, "timestamp": iso(datetime.now(timezone.utc).timestamp()),
        })
        known[item["key"]] = asha
        added += 1
    return known, added


# --------------------------------------------------------------------------
# Upload helpers (versioned file ids, same scheme as pi-appwrite-backup)
# --------------------------------------------------------------------------

def upload_versioned(ap: Appwrite, bucket: str, base_id: str, name: str, blob: bytes, prev_files: list | None, keep: int):
    files = list(prev_files or [])
    file_id = None
    for rev in range(1, 51):
        candidate = base_id if rev == 1 else f"{base_id}-r{rev}"
        if len(candidate) > 36:
            continue
        try:
            ap.create_file(bucket, candidate, name, blob)
            file_id = candidate
            break
        except AppwriteError as e:
            if is_conflict(e):
                continue
            raise
    if not file_id:
        raise RuntimeError(f"could not allocate file id under {base_id}")
    rev_no = max((f.get("rev", 1) for f in files), default=0) + 1
    files.append({"fileId": file_id, "rev": rev_no, "at": iso(datetime.now(timezone.utc).timestamp())})
    while len(files) > max(1, keep):
        old = files.pop(0)
        try:
            ap.delete_file(bucket, old["fileId"])
        except AppwriteError:
            pass
    return file_id, files, rev_no


def chunk_rows(rows, max_rows=90, max_bytes=3_000_000):
    out, cur, size = [], [], 0
    for r in rows:
        n = len(jdump(r)) + 2
        if cur and (len(cur) >= max_rows or size + n > max_bytes):
            out.append(cur)
            cur, size = [], 0
        cur.append(r)
        size += n
    if cur:
        out.append(cur)
    return out


# --------------------------------------------------------------------------
# Sync
# --------------------------------------------------------------------------

def journal_rev(conn, sid: str) -> int:
    """Highest change-journal revision for a session — Hermes appends one row per transcript write."""
    row = conn.execute(
        "SELECT MAX(revision) FROM sessions_change_journal WHERE session_id = ?", (sid,)).fetchone()
    return int(row[0] or 0)


def is_dirty(sid: str, state: dict) -> bool:
    """Cheap live check against the change journal (no snapshot, no export).
    Sessions synced before this feature get baselined without a re-sync."""
    db = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True)
    try:
        cur = journal_rev(db, sid)
    finally:
        db.close()
    prev = state["sessions"].get(sid)
    if prev is None:
        return True
    if "journalRev" not in prev:
        prev["journalRev"] = cur
        save_state(state)
        return False
    return cur > prev["journalRev"]


def sync_session(ap: Appwrite, cfg: dict, state: dict, conn: sqlite3.Connection, sid: str) -> dict:
    jsonl, sess_row, msg_rows, artifacts = export_session(conn, sid, cfg)
    digest = sha_hex(jsonl)
    prev = state["sessions"].get(sid)
    if prev and prev.get("sha256") == digest:
        if "journalRev" not in prev:
            prev["journalRev"] = journal_rev(conn, sid)
            save_state(state)
        if prev.get("media") is None or prev.get("mediaV") != 3:
            pass  # transcript unchanged but media never (re)processed — fall through to media pass
        elif prev.get("metrics") is None:
            # one-time session-row refresh so pre-metrics rows gain apiCallCount/durationMin
            sess_row["lastSyncAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            ap.upsert_row(cfg["dbId"], cfg["tSessions"], "hs-" + sha_hex(sid.encode())[:24], sess_row)
            prev["metrics"] = True
            save_state(state)
            return {"status": "unchanged", "sessionId": sid}
        else:
            return {"status": "unchanged", "sessionId": sid}
        # transcript unchanged but media was never processed (media feature added later)
        media_plan = plan_media(conn.execute(
            "SELECT * FROM messages WHERE session_id = ? ORDER BY id", (sid,)).fetchall(), cfg)
        known, added = sync_media(ap, cfg, state, conn, sid, media_plan, prev)
        prev["media"] = known
        prev["mediaV"] = 3
        save_state(state)
        return {"status": "media-synced", "sessionId": sid, "artifacts": added}

    gz = gzip.compress(jsonl)
    now = iso(datetime.now(timezone.utc).timestamp())
    db_id = cfg["dbId"]

    # 1. transcript file first (new revision before old is pruned)
    base = "sid-" + sha_hex(sid.encode())[:24]
    file_id, files, rev = upload_versioned(ap, cfg["bSessions"], base, f"{sid}.jsonl.gz", gz, prev and prev.get("files"), cfg["keepRevisions"])

    # 2. message rows
    for chunk in chunk_rows(msg_rows):
        rows = []
        for r in chunk:
            rid = "hm-" + sha_hex((sid + ":" + r["entryId"]).encode())[:28]
            rows.append({"$id": rid, **r})
        ap.upsert_rows(db_id, cfg["tMessages"], rows)

    # 3. artifacts (disk content preferred, transcript fallback)
    known = dict((prev or {}).get("artifacts") or {})
    art_count = 0
    for p, info in artifacts.items():
        content, source = None, "disk"
        try:
            st = Path(p).stat()
            if st.st_size <= cfg["maxArtifactBytes"]:
                content = Path(p).read_bytes()
        except OSError:
            pass
        if content is None and not info["broken"] and info["transcript"]:
            content = info["transcript"].encode("utf-8")
            source = "transcript"
        if content is None:
            continue
        asha = sha_hex(content)
        if known.get(p) == asha:
            continue
        abase = "art-" + sha_hex((sid + ":" + p).encode())[:24]
        aid, _, _ = upload_versioned(ap, cfg["bArtifacts"], abase, os.path.basename(p), content, None, 1)
        ap.upsert_row(db_id, cfg["tArtifacts"], "ha-" + sha_hex((sid + ":" + p).encode())[:28], {
            "sessionId": sid[:96], "path": p[:768], "op": info["op"], "source": source,
            "sizeBytes": len(content), "sha256": asha, "fileId": aid,
            "timestamp": info["ts"] or now,
        })
        known[p] = asha
        art_count += 1

    # 4. media (pasted screenshots, voice messages, files)
    media_plan = plan_media(conn.execute(
        "SELECT * FROM messages WHERE session_id = ? ORDER BY id", (sid,)).fetchall(), cfg)
    media_known, media_added = sync_media(ap, cfg, state, conn, sid, media_plan, prev)

    # 5. Session row last — its presence with this sha marks a complete sync
    sess_row.update({"deviceId": state["deviceId"], "lastSyncAt": now,
                     "gzSizeBytes": len(gz), "sha256": digest, "fileId": file_id, "revision": rev})
    ap.upsert_row(db_id, cfg["tSessions"], "hs-" + sha_hex(sid.encode())[:24], sess_row)

    state["sessions"][sid] = {"sha256": digest, "syncedAt": now, "files": files,
                              "artifacts": known, "media": media_known, "mediaV": 3, "metrics": True,
                              "journalRev": journal_rev(conn, sid)}
    save_state(state)
    return {"status": "synced", "sessionId": sid, "entries": sess_row["entryCount"],
            "bytes": len(gz), "artifacts": art_count, "media": media_added}


def sync_by_id(sid: str) -> dict:
    """Sync one session by Hermes session id (used by hooks/commands)."""
    cfg = load_config()
    if not cfg.get("enabled", True):
        return {"status": "skipped", "reason": "disabled"}
    ap, state = make_client(cfg), load_state()
    snap, conn = snapshot_db()
    try:
        row = conn.execute("SELECT 1 FROM sessions WHERE id = ?", (sid,)).fetchone()
        if row is None:
            return {"status": "skipped", "reason": f"unknown session {sid}"}
        return sync_session(ap, cfg, state, conn, sid)
    finally:
        conn.close()
        os.unlink(snap)


def backfill_all(progress=None) -> dict:
    cfg = load_config()
    ap, state = make_client(cfg), load_state()
    snap, conn = snapshot_db()
    try:
        sids = [r["id"] for r in conn.execute(
            "SELECT id FROM sessions ORDER BY last_activity_at DESC").fetchall()]
        res = {"total": len(sids), "synced": 0, "unchanged": 0, "failed": 0}
        for i, sid in enumerate(sids, 1):
            try:
                r = sync_session(ap, cfg, state, conn, sid)
                res["synced" if r["status"] == "synced" else "unchanged"] += 1
                if progress:
                    progress(i, len(sids), sid, r)
            except Exception as e:
                res["failed"] += 1
                if progress:
                    progress(i, len(sids), sid, {"status": "failed", "error": str(e)})
        return res
    finally:
        conn.close()
        os.unlink(snap)


def search_messages(query: str, limit: int = 12) -> list:
    cfg = load_config()
    ap = make_client(cfg)
    res = ap.list_rows(cfg["dbId"], cfg["tMessages"], [
        {"method": "search", "attribute": "text", "values": [query]},
        {"orderDesc": "timestamp"}, {"limit": limit},
    ])
    return res.get("rows", [])


def list_sessions(limit: int = 5) -> list:
    cfg = load_config()
    ap = make_client(cfg)
    res = ap.list_rows(cfg["dbId"], cfg["tSessions"], [
        {"orderDesc": "lastSyncAt"}, {"limit": limit},
    ])
    return res.get("rows", [])