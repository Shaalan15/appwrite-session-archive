#!/usr/bin/env node
// titles.mjs — one-off: generate titles for Pi sessions that lack one.
// Merges into the existing Appwrite row (never nulls other columns) and caches
// the title in local state so future syncs skip regeneration.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { loadConfig, loadState, saveState, makeClients, readSessionFile, generateTitle, DB_ID, T_SESSIONS } from "./core.mjs";

const cfg = loadConfig();
const state = loadState();
const { tables } = makeClients(cfg);
const dir = join(homedir(), ".pi", "agent", "sessions");

const files = [];
for (const d of readdirSync(dir)) {
  const full = join(dir, d);
  try { if (!statSync(full).isDirectory()) continue; } catch { continue; }
  for (const f of readdirSync(full)) if (f.endsWith(".jsonl")) files.push(join(full, f));
}
console.log(`scanning ${files.length} session files…`);

let done = 0, skipped = 0, failed = 0;
for (const f of files) {
  try {
    const { entries } = readSessionFile(f);
    const header = entries.find((e) => e.type === "session") || {};
    const sid = header.id || f.split("_").slice(1).join("_").replace(/\.jsonl$/, "");
    if (!sid) { failed++; continue; }
    const prev = state.sessions[sid] || {};
    if (prev.title) { skipped++; continue; }
    const title = await generateTitle(entries, cfg);
    if (!title) { failed++; console.log(`  no title: ${sid.slice(0, 8)} ${f.split("/").pop()}`); continue; }
    let data = { sessionId: sid, title };
    try {
      const row = await tables.getRow(DB_ID, T_SESSIONS, sid);
      for (const [k, v] of Object.entries(row)) if (!k.startsWith("$")) data[k] = v;
      data.sessionId = sid; data.title = title;
    } catch { /* row missing — full sync will recreate it */ }
    await tables.upsertRow(DB_ID, T_SESSIONS, sid, data);
    state.sessions[sid] = { ...prev, title };
    saveState(state);
    done++;
    if (done % 10 === 0) console.log(`  ${done} titled…`);
  } catch (e) {
    failed++;
    console.log(`  ERR ${f}: ${String(e.message).slice(0, 90)}`);
  }
}
console.log(`done: ${done} titled, ${skipped} already had titles, ${failed} failed (of ${files.length})`);
