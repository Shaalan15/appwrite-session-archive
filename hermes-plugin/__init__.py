"""hermes-appwrite-backup — back up Hermes sessions, messages and artifacts to a
self-hosted Appwrite instance.

Triggers:
  - on_session_finalize / on_session_reset / on_session_delete hooks (full sync)
  - idle checkpoint: N minutes after a session's last turn (default 10, config
    idleCheckpointMinutes, 0 = off), synced only if the change journal says it moved
  - /backup-now, /backup-all, /backup-search, /backup-status commands

Sync runs in a background thread so hook callbacks never hit the plugin
hook_callback_timeout; failures are logged, never raised into the agent loop.
"""

from __future__ import annotations

import threading
import traceback


def _log(*a):
    print("[appwrite-backup]", *a, flush=True)


_idle_timers: dict[str, threading.Timer] = {}
_idle_lock = threading.Lock()


def register(ctx):
    from . import backup_core as core

    # ------------------------------------------------- idle checkpoint timers
    def _arm_idle(sid: str):
        try:
            cfg = core.load_config()
            mins = int(cfg.get("idleCheckpointMinutes", 10))
        except Exception:
            return
        if mins <= 0 or not sid:
            return

        def fire():
            with _idle_lock:
                _idle_timers.pop(sid, None)
            try:
                if not core.is_dirty(sid, core.load_state()):
                    return
                r = core.sync_by_id(sid)
                if r.get("status") in ("synced", "media-synced"):
                    _log(f"idle-checkpoint: {sid[:20]} synced ({r.get('entries', '?')} entries, "
                         f"{(r.get('bytes', 0) or 0) / 1024:.0f} KB gz)")
            except Exception:
                _log("idle-checkpoint exception\n" + traceback.format_exc())

        with _idle_lock:
            old = _idle_timers.get(sid)
            if old:
                old.cancel()
            t = threading.Timer(mins * 60, fire)
            t.daemon = True
            _idle_timers[sid] = t
            t.start()

    def _cancel_idle(sid):
        with _idle_lock:
            t = _idle_timers.pop(sid, None)
        if t:
            t.cancel()

    def on_turn_end(session_id=None, **kw):
        # fires after EVERY response (turn-scoped despite the name) — used only
        # to re-arm the idle timer; no network work happens here
        if session_id:
            _arm_idle(session_id)

    # ------------------------------------------------------------------ sync
    def _sync_bg(sid: str, label: str):
        def run():
            try:
                _cancel_idle(sid)
                r = core.sync_by_id(sid)
                if r.get("status") == "synced":
                    _log(f"{label}: {sid[:20]} synced ({r.get('entries')} entries, "
                         f"{(r.get('bytes', 0) / 1024):.0f} KB gz, {r.get('artifacts')} artifacts)")
                elif r.get("status") == "failed":
                    _log(f"{label}: FAILED {r}")
            except Exception:
                _log(f"{label}: exception\n{traceback.format_exc()}")
        threading.Thread(target=run, daemon=True).start()

    def on_finalize(session_id=None, **kw):
        if session_id:
            _sync_bg(session_id, "session_finalize")

    def on_reset(old_session_id=None, **kw):
        # the outgoing identity is done — archive it
        if old_session_id:
            _sync_bg(old_session_id, "session_reset")

    def on_delete(session_id=None, **kw):
        # archive before the local rows disappear (the point of the backup)
        if session_id:
            _sync_bg(session_id, "session_delete")

    ctx.register_hook("on_session_end", on_turn_end)
    ctx.register_hook("on_session_finalize", on_finalize)
    ctx.register_hook("on_session_reset", on_reset)
    ctx.register_hook("on_session_delete", on_delete)

    # --------------------------------------------------------------- commands
    def backup(session_id=None, **kw) -> str:
        if not session_id:
            return "no session id available for this conversation"
        try:
            r = core.sync_by_id(session_id)
        except Exception as e:
            return f"backup failed: {e}"
        st = r.get("status")
        if st == "synced":
            return (f"✓ {session_id[:16]}: {r['entries']} entries, "
                    f"{r['bytes'] / 1024:.0f} KB gz, {r['artifacts']} new artifacts")
        if st == "unchanged":
            return "✓ already in sync (no changes since last backup)"
        return f"skipped: {r.get('reason', st)}"

    def backup_all(**kw) -> str:
        try:
            res = core.backfill_all()
        except Exception as e:
            return f"backup-all failed: {e}"
        return (f"backup-all done: {res['synced']} synced, {res['unchanged']} unchanged, "
                f"{res['failed']} failed (of {res['total']})")

    def backup_search(args: str = "", **kw) -> str:
        q = (args or "").strip()
        if not q:
            return "usage: /backup-search <query>"
        try:
            rows = core.search_messages(q, 12)
        except Exception as e:
            return f"search failed: {e}"
        if not rows:
            return f'no matches for "{q}"'
        out = []
        for r in rows:
            snip = " ".join((r.get("text") or "").split())[:110]
            out.append(f"[{(r.get('timestamp') or '')[:16]}] {r.get('role') or r.get('type')} "
                       f"{(r.get('sessionId') or '')[:16]}: {snip}")
        return "\n".join(out)

    def backup_status(**kw) -> str:
        try:
            cfg = core.load_config()
            state = core.load_state()
        except Exception as e:
            return f"no usable config: {e}"
        try:
            recent = core.list_sessions(5)
        except Exception as e:
            return f"config ok ({cfg['endpoint']} / {cfg['projectId']}) but query failed: {e}"
        head = (f"endpoint={cfg['endpoint']} project={cfg['projectId']} db={cfg['dbId']} "
                f"device={state['deviceId'][:8]} tracked={len(state['sessions'])}")
        lines = [
            f"• {(s.get('startedAt') or '')[:16]} {(s.get('title') or s.get('slug') or '?')[:40]} "
            f"{s.get('messageCount')} msgs, {s.get('toolCallCount')} tools, "
            f"in {s.get('totalInput')}/out {s.get('totalOutput')} tok"
            for s in recent
        ]
        return "\n".join([head] + lines)

    ctx.register_command("backup-now", backup, description="Sync this session to Appwrite now")
    ctx.register_command("backup-all", backup_all, description="Backfill every Hermes session to Appwrite")
    ctx.register_command("backup-search", backup_search, description="Full-text search synced messages: /backup-search <query>")
    ctx.register_command("backup-status", backup_status, description="Show backup config + recent synced sessions")
