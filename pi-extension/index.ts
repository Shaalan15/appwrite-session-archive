// index.ts — Pi extension: back up sessions, messages and artifacts to self-hosted Appwrite.
// Triggers: session_shutdown (automatic) + /backup, /backup-all, /backup-search, /backup-status.
// Core logic lives in core.mjs so setup.mjs can reuse it outside Pi.

import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as core from "./core.mjs";

type Runtime = { cfg: any; state: any; clients: { tables: any; storage: any } };

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms / 1000}s`)), ms)),
  ]);
}

export default function (pi: ExtensionAPI) {
  let warnedNoConfig = false;

  function ensureRuntime(): Runtime | null {
    try {
      const cfg = core.loadConfig();
      if (cfg.enabled === false) return null;
      const state = core.loadState();
      return { cfg, state, clients: core.makeClients(cfg) };
    } catch (e: any) {
      if (!warnedNoConfig) {
        warnedNoConfig = true;
        console.error(`[appwrite-backup] disabled: ${e.message}`);
      }
      return null;
    }
  }

  // Pi creates a session file lazily, only once the session has a conversation. A session
  // that never got one (fresh /new or /clear) has a path but no file on disk — nothing to back up.
  function sessionFileOnDisk(ctx: ExtensionContext): string | null {
    const file = ctx.sessionManager.getSessionFile();
    if (!file || !existsSync(file)) return null;
    return file;
  }

  async function syncCurrentSession(rt: Runtime, ctx: ExtensionContext, onProgress?: (m: string) => void) {
    const file = ctx.sessionManager.getSessionFile();
    if (!file) return { status: "skipped", reason: "ephemeral session (no file)" };
    if (!existsSync(file)) return { status: "skipped", reason: "no conversation yet (session file not created)" };
    return core.syncSessionFile(file, rt.cfg, rt.state, rt.clients, onProgress);
  }

  pi.on("session_shutdown", async (_event, ctx) => {
    const rt = ensureRuntime();
    if (!rt) return;
    const file = sessionFileOnDisk(ctx);
    if (!file) return; // empty session — stay silent, there is nothing to sync
    const t0 = Date.now();
    // During shutdown the TUI render loop is dead — setStatus/notify are swallowed.
    // Write straight to the terminal instead.
    const say = (m: string) => { try { process.stdout.write(`⟲ ${m}\n`); } catch { /* ignore */ } };
    say("appwrite backup: syncing to Appwrite…");
    try {
      const r = await withTimeout(
        core.syncSessionFile(file, rt.cfg, rt.state, rt.clients, say),
        120_000, "appwrite backup",
      );
      const s = ((Date.now() - t0) / 1000).toFixed(1);
      if (r.status === "synced") {
        say(`✓ appwrite backup done in ${s}s · ${r.entries} entries, ${(r.bytes / 1024).toFixed(0)} KB gz, ${r.artifacts} artifacts`);
      } else if (r.status === "unchanged") {
        say(`✓ appwrite backup: already in sync (${s}s)`);
      } else {
        say(`appwrite backup skipped: ${r.reason ?? r.status}`);
      }
    } catch (e: any) {
      say(`✗ appwrite backup FAILED after ${((Date.now() - t0) / 1000).toFixed(1)}s: ${e.message}`);
    }
  });

  pi.registerCommand("backup", {
    description: "Sync the current session (transcript, messages, artifacts) to Appwrite",
    handler: async (_args, ctx) => {
      const rt = ensureRuntime();
      if (!rt) return;
      ctx.ui.notify("Backing up session to Appwrite…", "info");
      try {
        const r = await withTimeout(syncCurrentSession(rt, ctx), 120_000, "appwrite backup");
        if (r.status === "synced") {
          ctx.ui.notify(
            `✓ ${r.sessionId.slice(0, 8)}: ${r.entries} entries, ${(r.bytes / 1024).toFixed(0)} KB gz, ${r.artifacts} new artifacts`,
            "info",
          );
        } else if (r.status === "unchanged") {
          ctx.ui.notify("✓ already in sync (no changes since last backup)", "info");
        } else {
          ctx.ui.notify(`skipped: ${r.reason ?? r.status}`, "warning");
        }
      } catch (e: any) {
        ctx.ui.notify(`backup failed: ${e.message}`, "error");
      }
    },
  });

  pi.registerCommand("backup-all", {
    description: "Backfill: sync every local session file to Appwrite (unchanged ones are skipped)",
    handler: async (_args, ctx) => {
      const rt = ensureRuntime();
      if (!rt) return;
      ctx.ui.notify("backup-all: scanning ~/.pi/agent/sessions …", "info");
      try {
        const res = await core.backfillAll(rt.cfg, rt.state, (i, n, file, r) => {
          if (r.status === "failed") ctx.ui.notify(`backup-all [${i}/${n}] FAILED ${file}: ${r.error}`, "error");
        });
        ctx.ui.notify(`backup-all done: ${res.synced} synced, ${res.unchanged} unchanged, ${res.failed} failed`, "info");
      } catch (e: any) {
        ctx.ui.notify(`backup-all failed: ${e.message}`, "error");
      }
    },
  });

  pi.registerCommand("backup-search", {
    description: "Full-text search synced chat messages in Appwrite: /backup-search <query>",
    handler: async (args, ctx) => {
      const q = String(args ?? "").trim();
      if (!q) {
        ctx.ui.notify("usage: /backup-search <query>", "warning");
        return;
      }
      const rt = ensureRuntime();
      if (!rt) return;
      try {
        const rows = await core.searchMessages(rt.cfg, q, 12);
        if (!rows.length) {
          ctx.ui.notify(`no matches for "${q}"`, "info");
          return;
        }
        const lines = rows.map((r: any) => {
          const snip = String(r.text ?? "").replace(/\s+/g, " ").slice(0, 110);
          return `[${String(r.timestamp ?? "").slice(0, 16)}] ${r.role ?? r.type}${r.toolName ? "/" + r.toolName : ""} ${r.sessionId.slice(0, 8)}: ${snip}`;
        });
        ctx.ui.notify(lines.join("\n"), "info");
      } catch (e: any) {
        ctx.ui.notify(`search failed: ${e.message}`, "error");
      }
    },
  });

  pi.registerCommand("backup-status", {
    description: "Show Appwrite backup config and recent synced sessions",
    handler: async (_args, ctx) => {
      const rt = ensureRuntime();
      if (!rt) {
        ctx.ui.notify(`no config at ${core.CONFIG_PATH} — see extension README`, "warning");
        return;
      }
      try {
        const recent = await core.listSessions(rt.cfg, 5);
        const head = `endpoint=${rt.cfg.endpoint} project=${rt.cfg.projectId} device=${rt.state.deviceId.slice(0, 8)} tracked=${Object.keys(rt.state.sessions).length}`;
        const lines = recent.map((s: any) => {
          const cost = Number(s.totalCost ?? 0).toFixed(4);
          return `• ${String(s.startedAt ?? "").slice(0, 16)} ${(s.slug ?? "?").slice(0, 24)} ${s.messageCount} msgs, ${s.entryCount} entries, in ${s.totalInput}/out ${s.totalOutput} tok, $${cost}`;
        });
        ctx.ui.notify([head, ...lines].join("\n"), "info");
      } catch (e: any) {
        ctx.ui.notify(`status check failed: ${e.message}`, "error");
      }
    },
  });
}
