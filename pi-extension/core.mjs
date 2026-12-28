// core.mjs — Appwrite backup logic for Pi sessions.
// Shared by the Pi extension (index.ts) and the standalone setup/backfill script (setup.mjs).
//
// Design (agreed 2026-12-25):
//   - JSONL session files stay the source of truth; they are uploaded gzipped to Storage.
//   - TablesDB mirrors metadata (sessions), every entry (messages, full-text searchable),
//     and transcript-derived artifacts (files Pi wrote/edited).
//   - Sync triggers: session_shutdown + manual /backup (no periodic auto-checkpoint).
//   - Cross-device: browse/search in Appwrite only; no pull/resume.

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, renameSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { join, isAbsolute, resolve, basename, dirname, sep } from "node:path";
import { homedir, hostname } from "node:os";
import { Client, TablesDB, Storage, Permission, Role, Query, AppwriteException } from "node-appwrite";
import { TablesDBIndexType } from "node-appwrite";
import { InputFile } from "node-appwrite/file";

export const AGENT_DIR = join(homedir(), ".pi", "agent");
export const CONFIG_PATH = join(AGENT_DIR, "appwrite-backup.json");
export const STATE_PATH = join(AGENT_DIR, "appwrite-backup-state.json");
export const SESSIONS_DIR = join(AGENT_DIR, "sessions");

export const DB_ID = "pi";
export const T_SESSIONS = "sessions";
export const T_MESSAGES = "messages";
export const T_ARTIFACTS = "artifacts";
export const B_SESSIONS = "pi-sessions";
export const B_ARTIFACTS = "pi-artifacts";

const PERMS = [Permission.read(Role.users())];

const DEFAULTS = {
  enabled: true,
  keepRevisions: 3,
  maxTextChars: 100_000,
  maxArtifactBytes: 2 * 1024 * 1024,
  titleEnabled: true,
  titleEndpoint: "http://ai:8731/v1",
  titleModel: "halogen-qwen3.8-flash-next",
  ignoreDirs: ["node_modules", ".git", "dist", "build", ".next", ".venv", "__pycache__", ".cache", ".turbo", "coverage"],
};

// ---------------------------------------------------------------------------
// Config & state
// ---------------------------------------------------------------------------

export function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error(`config missing: create ${CONFIG_PATH} (see config.example.json)`);
  }
  const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  // Env var wins over config so the secret never has to live on disk.
  if (process.env.APPWRITE_API_KEY) raw.apiKey = process.env.APPWRITE_API_KEY;
  for (const k of ["endpoint", "projectId", "apiKey"]) {
    if (!raw[k]) throw new Error(`config invalid: ${CONFIG_PATH} missing "${k}"`);
  }
  return { ...DEFAULTS, ...raw };
}

export function loadState() {
  let s = {};
  try {
    if (existsSync(STATE_PATH)) s = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  } catch {
    s = {};
  }
  if (!s.deviceId) {
    s.deviceId = randomUUID();
    saveState(s);
  }
  if (!s.sessions) s.sessions = {};
  return s;
}

export function saveState(state) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  const tmp = STATE_PATH + ".tmp";
  writeFileSync(tmp, JSON.stringify(state, null, 1));
  renameSync(tmp, STATE_PATH);
}

export function makeClients(cfg) {
  const client = new Client().setEndpoint(cfg.endpoint).setProject(cfg.projectId).setKey(cfg.apiKey);
  return { tables: new TablesDB(client), storage: new Storage(client) };
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const sha = (s) => createHash("sha256").update(s).digest("hex");
const clip = (s, n) => (typeof s === "string" && s.length > n ? s.slice(0, n) + "\n…[truncated]" : s || "");
const safeJson = (v) => {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};
const isIso = (s) => typeof s === "string" && !Number.isNaN(Date.parse(s));
const nowIso = () => new Date().toISOString();

export function readSessionFile(filePath) {
  const raw = readFileSync(filePath);
  const entries = [];
  for (const line of raw.toString("utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      entries.push(JSON.parse(t));
    } catch {
      /* tolerate malformed lines */
    }
  }
  return { raw, sha256: sha(raw), entries };
}

function contentToText(message, maxChars) {
  const c = message?.content;
  if (typeof c === "string") return clip(c, maxChars);
  if (!Array.isArray(c)) return "";
  const parts = [];
  let hasImage = false;
  for (const b of c) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && b.text) parts.push(b.text);
    else if (b.type === "thinking" && b.thinking) parts.push(b.thinking);
    else if (b.type === "toolCall") parts.push(`[toolCall ${b.name}] ${clip(safeJson(b.arguments), 2000)}`);
    else if (b.type === "image") hasImage = true;
  }
  if (hasImage) parts.push("[image]");
  return clip(parts.join("\n"), maxChars);
}

function firstToolName(message) {
  const c = message?.content;
  if (!Array.isArray(c)) return null;
  for (const b of c) if (b?.type === "toolCall") return b.name || null;
  return null;
}

/** Ask the local model for a 2-5 word title. Returns null on any failure (titles are best-effort). */
export async function generateTitle(entries, cfg) {
  if (cfg.titleEnabled === false || !cfg.titleEndpoint) return null;
  const textOf = (m) => {
    const c = m?.content;
    if (typeof c === "string") return c;
    if (Array.isArray(c)) return c.filter((b) => b?.type === "text").map((b) => b.text).join(" ");
    return "";
  };
  const user = entries.find((e) => e.type === "message" && e.message?.role === "user");
  const asst = entries.find((e) => e.type === "message" && e.message?.role === "assistant");
  const u = textOf(user?.message).slice(0, 700).trim();
  if (!u) return null;
  const a = textOf(asst?.message).slice(0, 300).trim();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    const res = await fetch(cfg.titleEndpoint.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        model: cfg.titleModel || "halogen-qwen3.8-flash-next",
        temperature: 0.3,
        max_tokens: 300,
        messages: [{ role: "user", content: `Give a 2-5 word title for this chat. Reply with ONLY the title, no quotes.\n\nUser: ${u}\nAssistant: ${a}` }],
      }),
    });
    clearTimeout(timer);
    const d = await res.json();
    const title = String(d?.choices?.[0]?.message?.content || "")
      .trim().replace(/^["'\s]+|["'\s]+$/g, "").split("\n")[0].slice(0, 80);
    return title || null;
  } catch {
    return null;
  }
}

/** Build message-table rows for every entry except the header. */
function buildMessageRows(sid, entries, cfg) {
  const rows = [];
  for (const e of entries) {
    if (!e || e.type === "session") continue;
    const row = {
      $id: "m-" + sha(sid + ":" + (e.id ?? safeJson(e).slice(0, 64))).slice(0, 32),
      sessionId: sid,
      entryId: String(e.id ?? "").slice(0, 32) || null,
      parentId: String(e.parentId ?? "").slice(0, 32) || null,
      type: String(e.type ?? "unknown").slice(0, 32),
      role: null,
      toolName: null,
      text: "",
      timestamp: isIso(e.timestamp) ? e.timestamp : nowIso(),
      model: null,
      inputTokens: null,
      outputTokens: null,
      costTotal: null,
      hasImage: false,
    };
    if (e.type === "message" && e.message) {
      const m = e.message;
      row.role = String(m.role ?? "").slice(0, 32) || null;
      if (row.role === "toolResult") row.toolName = String(m.toolName ?? "").slice(0, 64) || null;
      else row.toolName = firstToolName(m);
      if (row.role === "model") row.role = "system";
      // Skip system prompt/tool-schema text: it pollutes full-text search.
      row.text = row.role === "system" ? "" : contentToText(m, cfg.maxTextChars);
      if (m.model) row.model = String(m.model).slice(0, 128);
      if (m.usage) {
        row.inputTokens = Number(m.usage.input ?? 0) + Number(m.usage.cacheRead ?? 0) + Number(m.usage.cacheWrite ?? 0);
        row.outputTokens = Number(m.usage.output ?? 0);
        row.costTotal = Number(m.usage.cost?.total ?? 0);
      }
      row.hasImage = Array.isArray(m.content) && m.content.some((b) => b?.type === "image");
    } else if (e.type === "model_change") {
      row.text = `model change: ${e.provider ?? "?"}/${e.modelId ?? "?"}`;
    } else if (e.type === "thinking_level_change") {
      row.text = `thinking level: ${e.thinkingLevel}`;
    } else if (e.type === "usage") {
      row.inputTokens = Number(e.usage?.input ?? 0);
      row.outputTokens = Number(e.usage?.output ?? 0);
      row.costTotal = Number(e.usage?.cost?.total ?? 0);
      row.text = `usage: ${e.kind ?? "?"}`;
    } else if (e.type === "compaction" && e.compaction) {
      row.text = clip(e.compaction.summary ?? "", cfg.maxTextChars);
    } else {
      row.text = clip(safeJson(e), cfg.maxTextChars);
    }
    rows.push(row);
  }
  return rows;
}

/** Aggregate session-level stats for the sessions table + analytics. */
export function buildSessionStats(header, entries) {
  const models = new Set();
  const providers = new Set();
  let messageCount = 0;
  let toolCallCount = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalCost = 0;
  let apiCallCount = 0;
  let firstTs = header?.timestamp ? Date.parse(header.timestamp) : null;
  let lastTs = firstTs;
  for (const e of entries) {
    const ts = e.timestamp ? Date.parse(e.timestamp) : null;
    if (ts) { if (firstTs === null || ts < firstTs) firstTs = ts; if (lastTs === null || ts > lastTs) lastTs = ts; }
    if (e.type === "message" && e.message) {
      messageCount++;
      const m = e.message;
      if (m.model) models.add(String(m.model));
      if (m.provider) providers.add(String(m.provider));
      if (Array.isArray(m.content)) toolCallCount += m.content.filter((b) => b?.type === "toolCall").length;
      if (m.usage) {
        apiCallCount++;
        totalInput += Number(m.usage.input ?? 0);
        totalOutput += Number(m.usage.output ?? 0);
        cacheRead += Number(m.usage.cacheRead ?? 0);
        cacheWrite += Number(m.usage.cacheWrite ?? 0);
        totalCost += Number(m.usage.cost?.total ?? 0);
      }
    } else if (e.type === "model_change") {
      if (e.modelId) models.add(String(e.modelId));
      if (e.provider) providers.add(String(e.provider));
    } else if (e.type === "usage" && e.usage) {
      totalInput += Number(e.usage.input ?? 0);
      totalOutput += Number(e.usage.output ?? 0);
      cacheRead += Number(e.usage.cacheRead ?? 0);
      cacheWrite += Number(e.usage.cacheWrite ?? 0);
      totalCost += Number(e.usage.cost?.total ?? 0);
    }
  }
  return {
    startedAt: isIso(header?.timestamp) ? header.timestamp : nowIso(),
    cwd: String(header?.cwd ?? "").slice(0, 512),
    models: [...models].slice(0, 20).join(",").slice(0, 512),
    providers: [...providers].slice(0, 10).join(",").slice(0, 256),
    entryCount: entries.length,
    messageCount,
    toolCallCount,
    totalInput,
    totalOutput,
    cacheRead,
    cacheWrite,
    totalCost: Math.round(totalCost * 1e6) / 1e6,
    apiCallCount,
    durationMin: firstTs && lastTs && lastTs > firstTs ? Math.round((lastTs - firstTs) / 600) / 10 : 0,
  };
}

/**
 * Determine which files the session produced (transcript-derived).
 * Returns Map<absPath, {op, transcript, broken, ts}>.
 */
export function planArtifacts(entries, cwd, cfg) {
  const byPath = new Map();
  const abs = (p) => (isAbsolute(p) ? p : resolve(cwd || "/", p));
  const ignored = (p) => {
    const segs = p.split(sep);
    return segs.some((s) => cfg.ignoreDirs.includes(s));
  };
  // browser_screenshot reports its saved file in the tool RESULT, keyed by call id
  const shots = new Map();
  for (const e of entries) {
    const m = e.message;
    if (e.type !== "message" || !m || m.role !== "toolResult" || m.toolName !== "browser_screenshot") continue;
    const text = Array.isArray(m.content) ? m.content.map((b) => b?.text || "").join("") : String(m.content || "");
    const sm = /Screenshot saved: (\S+)/.exec(text);
    if (sm && m.toolCallId) shots.set(m.toolCallId, sm[1]);
  }
  for (const e of entries) {
    const m = e.message;
    if (e.type !== "message" || !m || m.role !== "assistant" || !Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b?.type !== "toolCall") continue;
      const a = b.arguments ?? {};
      if (b.name === "browser_screenshot" && shots.has(b.id)) {
        const p = abs(shots.get(b.id));
        if (!ignored(p)) byPath.set(p, { op: "screenshot", transcript: "", broken: false, ts: e.timestamp });
      } else if (b.name === "write" && typeof a.path === "string") {
        const p = abs(a.path);
        if (!ignored(p)) byPath.set(p, { op: "write", transcript: typeof a.content === "string" ? a.content : "", broken: false, ts: e.timestamp });
      } else if (b.name === "edit" && typeof a.path === "string") {
        const p = abs(a.path);
        if (ignored(p)) continue;
        const cur = byPath.get(p);
        let text = cur?.transcript ?? "";
        let ok = !!cur && !cur.broken;
        for (const ed of Array.isArray(a.edits) ? a.edits : []) {
          if (typeof ed?.oldText === "string" && text.includes(ed.oldText)) text = text.replace(ed.oldText, ed.newText ?? "");
          else ok = false;
        }
        byPath.set(p, { op: "edit", transcript: ok ? text : (cur?.transcript ?? ""), broken: !ok, ts: e.timestamp });
      }
    }
  }
  return byPath;
}

// ---------------------------------------------------------------------------
// Upload helpers
// ---------------------------------------------------------------------------

function isConflict(e) {
  return e instanceof AppwriteException && (e.code === 409 || /already exists|duplicate/i.test(e.message || ""));
}

/**
 * Upload a buffer as a file, versioned under baseId (<= 32 chars).
 * First revision uses baseId; later ones get "-rN" suffixes.
 * Deletes files beyond cfg.keepRevisions. Returns { fileId, files }.
 */
async function uploadVersioned(storage, bucketId, baseId, name, buffer, prevFiles, keep) {
  const files = Array.isArray(prevFiles) ? [...prevFiles] : [];
  let fileId = null;
  for (let rev = 1; rev <= 50; rev++) {
    const candidate = rev === 1 ? baseId : `${baseId}-r${rev}`;
    if (candidate.length > 36) continue;
    try {
      await storage.createFile(bucketId, candidate, InputFile.fromBuffer(buffer, name), PERMS);
      fileId = candidate;
      break;
    } catch (e) {
      if (isConflict(e)) continue;
      throw e;
    }
  }
  if (!fileId) throw new Error(`could not allocate file id under ${baseId}`);
  const rev = files.length ? Math.max(...files.map((f) => f.rev ?? 1)) + 1 : 1;
  files.push({ fileId, rev, at: nowIso() });
  while (files.length > Math.max(1, keep)) {
    const old = files.shift();
    try {
      await storage.deleteFile(bucketId, old.fileId);
    } catch {
      /* stale revision already gone */
    }
  }
  return { fileId, files, rev };
}

function chunkRows(rows, maxRows = 90, maxBytes = 3_000_000) {
  const out = [];
  let cur = [];
  let bytes = 0;
  for (const r of rows) {
    const size = safeJson(r).length + 2;
    if (cur.length && (cur.length >= maxRows || bytes + size > maxBytes)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += size;
  }
  if (cur.length) out.push(cur);
  return out;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

/**
 * Sync one session JSONL file to Appwrite. Idempotent: skips when sha unchanged.
 * Returns { status, sessionId, entries, artifacts, bytes }.
 */
export async function syncSessionFile(filePath, cfg, state, clients, onProgress) {
  const say = typeof onProgress === "function" ? onProgress : () => {};
  const { tables, storage } = clients;
  const { raw, sha256, entries } = readSessionFile(filePath);
  const header = entries.find((e) => e.type === "session") ?? {};
  const sid = header.id || basename(filePath).split("_").slice(1).join("_").replace(/\.jsonl$/, "");
  if (!sid) throw new Error(`cannot determine session id for ${filePath}`);

  const prev = state.sessions[sid];
  if (prev && prev.sha256 === sha256) return { status: "unchanged", sessionId: sid };
  // Only announce once there is actual work — callers use say() for progress on the frozen screen.
  say("appwrite backup: syncing to Appwrite…");

  const slug = basename(dirname(filePath));
  const stats = buildSessionStats(header, entries);
  const gz = gzipSync(raw);
  let title = prev?.title ?? null;
  if (!title) { say("generating title…"); title = await generateTitle(entries, cfg); }

  // 1. Upload the gzipped transcript (new revision first, old deleted after — no gap).
  say(`uploading transcript (${(gz.length / 1024).toFixed(0)} KB gz)…`);
  const baseId = "sid-" + sid.replace(/-/g, "").slice(0, 28);
  const up = await uploadVersioned(storage, B_SESSIONS, baseId, `${sid}.jsonl.gz`, gz, prev?.files, cfg.keepRevisions);

  // 2. Upsert message rows in batches.
  const msgRows = buildMessageRows(sid, entries, cfg);
  say(`syncing ${msgRows.length} messages…`);
  let rowsDone = 0;
  for (const chunk of chunkRows(msgRows)) {
    await tables.upsertRows(DB_ID, T_MESSAGES, chunk);
    rowsDone += chunk.length;
    say(`messages ${Math.min(rowsDone, msgRows.length)}/${msgRows.length}…`);
  }

  // 3. Artifacts: prefer current on-disk content, fall back to transcript reconstruction.
  const plan = planArtifacts(entries, stats.cwd, cfg);
  const knownArtifacts = prev?.artifacts ?? {};
  const artifactShas = { ...knownArtifacts };
  let artifactCount = 0;
  let artifactSeen = 0;
  say(`checking ${plan.size} artifacts…`);
  for (const [p, info] of plan) {
    artifactSeen++;
    let content = null;
    let source = "disk";
    try {
      const st = statSync(p);
      if (st.isFile() && st.size <= cfg.maxArtifactBytes) content = readFileSync(p);
    } catch {
      /* not on disk */
    }
    if (content === null && !info.broken && info.transcript) {
      content = Buffer.from(info.transcript, "utf8");
      source = "transcript";
    }
    if (content === null) continue;
    const asha = sha(content);
    if (knownArtifacts[p] === asha) continue; // already archived with this exact content
    say(`artifact ${artifactCount + 1} new · ${basename(p)} (${(content.length / 1024).toFixed(0)} KB)…`);
    const artBase = "art-" + sha(sid + ":" + p).slice(0, 28);
    const aup = await uploadVersioned(storage, B_ARTIFACTS, artBase, basename(p), content, undefined, 1);
    await tables.upsertRow(DB_ID, T_ARTIFACTS, "a-" + sha(sid + ":" + p).slice(0, 32), {
      sessionId: sid,
      path: p.slice(0, 768),
      op: info.op,
      source,
      sizeBytes: content.length,
      sha256: asha,
      fileId: aup.fileId,
      timestamp: isIso(info.ts) ? info.ts : nowIso(),
    });
    artifactShas[p] = asha;
    artifactCount++;
  }

  // 4. Session row last — its presence with this sha marks a complete sync.
  await tables.upsertRow(DB_ID, T_SESSIONS, sid, {
    sessionId: sid,
    title,
    deviceId: state.deviceId,
    hostname: hostname(),
    cwd: stats.cwd,
    slug,
    startedAt: stats.startedAt,
    lastSyncAt: nowIso(),
    entryCount: stats.entryCount,
    messageCount: stats.messageCount,
    toolCallCount: stats.toolCallCount,
    models: stats.models,
    providers: stats.providers,
    totalInput: stats.totalInput,
    totalOutput: stats.totalOutput,
    cacheRead: stats.cacheRead,
    cacheWrite: stats.cacheWrite,
    totalCost: stats.totalCost,
    apiCallCount: stats.apiCallCount,
    durationMin: stats.durationMin,
    sizeBytes: raw.length,
    gzSizeBytes: gz.length,
    sha256,
    fileId: up.fileId,
    revision: up.rev,
  });

  state.sessions[sid] = { sha256, title, syncedAt: nowIso(), files: up.files, artifacts: artifactShas };
  saveState(state);

  return { status: "synced", sessionId: sid, entries: entries.length, artifacts: artifactCount, bytes: gz.length };
}

/** Sync every session file under ~/.pi/agent/sessions (initial backfill / catch-up). */
export async function backfillAll(cfg, state, onProgress) {
  const clients = makeClients(cfg);
  const files = [];
  if (existsSync(SESSIONS_DIR)) {
    for (const dir of readdirSync(SESSIONS_DIR)) {
      const full = join(SESSIONS_DIR, dir);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      for (const f of readdirSync(full)) if (f.endsWith(".jsonl")) files.push(join(full, f));
    }
  }
  files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const result = { total: files.length, synced: 0, unchanged: 0, failed: 0 };
  let i = 0;
  for (const f of files) {
    i++;
    try {
      const r = await syncSessionFile(f, cfg, state, clients);
      result[r.status === "synced" ? "synced" : "unchanged"]++;
      if (onProgress) onProgress(i, files.length, f, r);
    } catch (e) {
      result.failed++;
      if (onProgress) onProgress(i, files.length, f, { status: "failed", error: e.message });
    }
  }
  return result;
}

/** Full-text search across synced messages. */
export async function searchMessages(cfg, query, limit = 15) {
  const { tables } = makeClients(cfg);
  const res = await tables.listRows(DB_ID, T_MESSAGES, [Query.search("text", query), Query.orderDesc("timestamp"), Query.limit(limit)]);
  return res.rows ?? [];
}

/** Recent sessions, newest sync first. */
export async function listSessions(cfg, limit = 15) {
  const { tables } = makeClients(cfg);
  const res = await tables.listRows(DB_ID, T_SESSIONS, [Query.orderDesc("lastSyncAt"), Query.limit(limit)]);
  return res.rows ?? [];
}
