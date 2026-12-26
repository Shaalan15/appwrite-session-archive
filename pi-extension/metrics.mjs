#!/usr/bin/env node
// metrics.mjs — one-off: backfill apiCallCount/durationMin into existing pi.sessions rows.
// Partial upsert (PUT) — only touches the two new columns on rows that already exist.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { loadConfig, makeClients, readSessionFile, buildSessionStats, DB_ID, T_SESSIONS } from "./core.mjs";

const cfg = loadConfig();
const { tables } = makeClients(cfg);
const dir = join(homedir(), ".pi", "agent", "sessions");

const files = [];
for (const d of readdirSync(dir)) {
  const full = join(dir, d);
  try { if (!statSync(full).isDirectory()) continue; } catch { continue; }
  for (const f of readdirSync(full)) if (f.endsWith(".jsonl")) files.push(join(full, f));
}
console.log(`scanning ${files.length} session files…`);

let done = 0, missing = 0, failed = 0;
for (const f of files) {
  try {
    const { entries } = readSessionFile(f);
    const header = entries.find((e) => e.type === "session") || {};
    const sid = header.id || f.split("_").slice(1).join("_").replace(/\.jsonl$/, "");
    try { await tables.getRow(DB_ID, T_SESSIONS, sid); }
    catch { missing++; continue; } // row absent — a full sync will create it complete
    const stats = buildSessionStats(header, entries);
    await tables.upsertRow(DB_ID, T_SESSIONS, sid, {
      apiCallCount: stats.apiCallCount,
      durationMin: stats.durationMin,
    });
    done++;
  } catch (e) {
    failed++;
    console.log(`  ERR ${f}: ${String(e.message).slice(0, 90)}`);
  }
}
console.log(`metrics: ${done} updated, ${missing} rows absent (skipped), ${failed} failed (of ${files.length})`);
