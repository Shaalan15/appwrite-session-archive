import { EP, PROJ, AGENTS, SHARE, type Agent } from "./config";

const SS_KEY = "hist.sess";
export class AuthError extends Error {}

function sess(): { secret: string } | null {
  try { return JSON.parse(localStorage.getItem(SS_KEY) || "null"); } catch { return null; }
}
export const isAuthed = () => !!sess();
export function logout() {
  localStorage.removeItem(SS_KEY);
  fetch(`${EP}/account/sessions/current`, { method: "DELETE", credentials: "include",
    headers: { "X-Appwrite-Project": PROJ } }).catch(() => {});
}

export async function login(email: string, password: string) {
  const r = await fetch(`${EP}/account/sessions/email`, {
    method: "POST", credentials: "include",
    headers: { "Content-Type": "application/json", "X-Appwrite-Project": PROJ },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(r.status === 401 ? "Wrong email or password" : `Login failed (${r.status})`);
  const d = await r.json();
  localStorage.setItem(SS_KEY, JSON.stringify({ id: d.$id, secret: d.secret }));
}

async function req<T = any>(path: string, params?: Record<string, string[]>): Promise<T> {
  const s = sess();
  const url = new URL(EP + path);
  for (const [k, vs] of Object.entries(params || {})) for (const v of vs) url.searchParams.append(k, v);
  const r = await fetch(url, {
    credentials: "include",
    headers: { "X-Appwrite-Project": PROJ, ...(s ? { "X-Appwrite-Session": s.secret } : {}) },
  });
  if (r.status === 401) { logout(); throw new AuthError("session expired"); }
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
}

const q = (method: string, values?: (string | number)[], attribute?: string) =>
  JSON.stringify(attribute ? { method, attribute, values } : { method, values });

/** Paginated full-table fetch (Appwrite pages cap at 100). */
export async function listRows(db: string, table: string, extra: string[] = []): Promise<any[]> {
  const out: any[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = await req(`/tablesdb/${db}/tables/${table}/rows`, {
      "queries[]": [...extra, q("limit", [100]), q("offset", [offset])],
    });
    out.push(...(page.rows || []));
    if ((page.rows || []).length < 100) break;
  }
  return out;
}

export async function fetchAllSessions() {
  const [pi, hm] = await Promise.all([
    listRows(AGENTS.pi.db, "sessions", [q("orderDesc", ["startedAt"], "startedAt")]),
    listRows(AGENTS.hermes.db, "sessions", [q("orderDesc", ["startedAt"], "startedAt")]),
  ]);
  return { pi, hermes: hm };
}

export async function searchMessages(term: string, includeTools = false) {
  const mk = (db: string) => {
    const extra = [q("search", [term], "text"), q("orderDesc", ["timestamp"], "timestamp")];
    if (!includeTools) extra.push(q("equal", ["user", "assistant"], "role"));
    return listRows(db, "messages", extra).then((rows) => rows.slice(0, 25));
  };
  const [pi, hm] = await Promise.all([mk(AGENTS.pi.db), mk(AGENTS.hermes.db)]);
  return [...pi, ...hm].sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));
}

export async function artifactsFor(agent: Agent, sessionId: string) {
  const a = AGENTS[agent];
  return listRows(a.db, "artifacts", [q("equal", [sessionId], "sessionId")]);
}

export async function mediaFor(agent: Agent, sessionId: string) {
  const a = AGENTS[agent];
  if (!a.mediaTable) return [];
  return listRows(a.db, a.mediaTable, [q("equal", [sessionId], "sessionId")]);
}

export async function fetchMediaBlob(fileId: string): Promise<Blob> {
  const s = sess();
  const r = await fetch(`${EP}/storage/buckets/${AGENTS.hermes.mediaBucket}/files/${fileId}/download`, {
    credentials: "include",
    headers: { "X-Appwrite-Project": PROJ, ...(s ? { "X-Appwrite-Session": s.secret } : {}) },
  });
  if (!r.ok) throw new Error(`media ${fileId} -> ${r.status}`);
  return r.blob();
}

/** Download + gunzip a transcript file (native DecompressionStream). */
export async function fetchTranscript(agent: Agent, fileId: string): Promise<any[]> {
  const s = sess();
  const r = await fetch(`${EP}/storage/buckets/${AGENTS[agent].bucket}/files/${fileId}/download`, {
    credentials: "include",
    headers: { "X-Appwrite-Project": PROJ, ...(s ? { "X-Appwrite-Session": s.secret } : {}) },
  });
  if (!r.ok) throw new Error(`transcript ${fileId} -> ${r.status}`);
  const ds = new DecompressionStream("gzip");
  const text = await new Response(r.body!.pipeThrough(ds)).text();
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

export async function fetchArtifactText(agent: Agent, fileId: string): Promise<string> {
  const s = sess();
  const r = await fetch(`${EP}/storage/buckets/${AGENTS[agent].artBucket}/files/${fileId}/download`, {
    credentials: "include",
    headers: { "X-Appwrite-Project": PROJ, ...(s ? { "X-Appwrite-Session": s.secret } : {}) },
  });
  if (!r.ok) throw new Error(`artifact ${fileId} -> ${r.status}`);
  return r.text();
}

export async function fetchBlob(agent: Agent, kind: "bucket" | "artBucket", fileId: string): Promise<Blob> {
  const s = sess();
  const r = await fetch(`${EP}/storage/buckets/${AGENTS[agent][kind]}/files/${fileId}/download`, {
    credentials: "include",
    headers: { "X-Appwrite-Project": PROJ, ...(s ? { "X-Appwrite-Session": s.secret } : {}) },
  });
  if (!r.ok) throw new Error(`download ${fileId} -> ${r.status}`);
  return r.blob();
}

// ── share links ─────────────────────────────────────────────────────────

/** Session-authenticated write helper (the read-only req() above stays untouched). */
async function reqWrite<T = any>(method: string, path: string, opts: { body?: any; form?: FormData } = {}): Promise<T> {
  const s = sess();
  const headers: Record<string, string> = { "X-Appwrite-Project": PROJ, ...(s ? { "X-Appwrite-Session": s.secret } : {}) };
  if (!opts.form) headers["Content-Type"] = "application/json";
  const r = await fetch(EP + path, {
    method,
    credentials: "include",
    headers,
    ...(opts.form ? { body: opts.form } : opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (r.status === 401) { logout(); throw new AuthError("session expired"); }
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
}

export async function createShareFile(token: string, json: string): Promise<any> {
  const form = new FormData();
  form.append("fileId", token);
  form.append("file", new File([json], `${token}.json`, { type: "application/json" }));
  form.append("permissions[]", 'read("users")');
  return reqWrite("POST", `/storage/buckets/${SHARE.bucket}/files`, { form });
}

export async function createShareRow(token: string, data: { agent: string; sessionId: string; title: string; expiresAt: string | null }): Promise<any> {
  return reqWrite("POST", `/tablesdb/${SHARE.db}/tables/${SHARE.table}/rows`, {
    body: { rowId: token, data, permissions: ['read("users")'] },
  });
}

/** Revoke = delete the control row (instant), then best-effort delete the payload file. */
export async function deleteShare(token: string): Promise<void> {
  await reqWrite("DELETE", `/tablesdb/${SHARE.db}/tables/${SHARE.table}/rows/${token}`);
  await reqWrite("DELETE", `/storage/buckets/${SHARE.bucket}/files/${token}`).catch((e) => console.warn("share file delete failed:", e?.message || e));
}

export async function listShares(): Promise<any[]> {
  return listRows(SHARE.db, SHARE.table);
}

export type ShareResult = { status: "ok"; expiresAt: string | null; snapshot: any } | { status: "expired" | "notfound" | "badtoken" };

/** Guest path: pure function call — no session header, no cookies. */
export async function resolveShare(token: string): Promise<ShareResult> {
  const r = await fetch(`${EP}/functions/${SHARE.fn}/executions`, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json", "X-Appwrite-Project": PROJ },
    body: JSON.stringify({ body: JSON.stringify({ token }), async: false }),
  });
  if (!r.ok) throw new Error(`resolve ${token} -> ${r.status}`);
  const d = await r.json();
  const code = d.responseStatusCode ?? d.response?.statusCode ?? 0;
  let payload: any = {};
  try { payload = JSON.parse(d.responseBody ?? d.response?.body ?? "{}"); } catch { /* keep empty */ }
  if (code === 200 && payload.status === "ok") return { status: "ok", expiresAt: payload.expiresAt ?? null, snapshot: payload.snapshot };
  if (code === 410) return { status: "expired" };
  if (code === 404) return { status: "notfound" };
  return { status: "badtoken" };
}
