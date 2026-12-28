import { signal, computed } from "@preact/signals";
import * as api from "./api";
import type { Agent } from "./config";
import { normalizeHermes, normalizePi, type TItem } from "./normalize";
import { collectOps, diffLines, collapse, type DiffLine } from "./diff";
import { pairTools } from "./toolview";

export type Row = any & { agent: Agent };

export const authed = signal(api.isAuthed());
export const booting = signal(true);
export const error = signal("");

export const sessions = signal<Row[]>([]);
export const artCounts = signal<Record<string, number>>({});
export const agentFilter = signal<"all" | Agent>("all");
export const query = signal("");
export const searchResults = signal<Row[] | null>(null);
export const searching = signal(false);

export const selected = signal<Row | null>(null);
export const tab = signal<"transcript" | "artifacts" | "info">("transcript");
export const transcript = signal<TItem[] | null>(null);
export const transcriptMeta = signal<{ title: string; startedAt: string; models: string } | null>(null);
export const artifacts = signal<any[] | null>(null);
export const media = signal<any[]>([]);
export const openArtifact = signal<OpenArt | null>(null);
export type OpenArt = {
  path: string; text: string;
  diff: (DiffLine | { t: "gap"; n: number })[] | null;
  patches: { old: string; new: string }[];
  mode: "diff" | "hunks" | "file";
  dataUrl?: string | null;
};
export const loadingDetail = signal(false);
export const railOpen = signal(true);
export const drawerOpen = signal(false);
export const sharesPanel = signal(false);
export const lightbox = signal<{ src: string; name?: string } | null>(null);
export const theme = signal(document.documentElement.dataset.theme || "archive");

// ── View Transitions (Chromium / Safari 18.2+ / Firefox 144+; fade fallback otherwise)
let vtDir: "fade" | "down" | "up" = "fade";
export const setVtDir = (d: "fade" | "down" | "up") => { vtDir = d; };
export function vt(fn: () => void) {
  const doc = document as any;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof doc.startViewTransition !== "function" || reduce) { fn(); return; }
  const cls = vtDir === "down" ? "vt-down" : vtDir === "up" ? "vt-up" : "";
  if (cls) doc.documentElement.classList.add(cls);
  const t = doc.startViewTransition(fn);
  t.finished.finally(() => { if (cls) doc.documentElement.classList.remove(cls); });
}
export const setTab = (id: "transcript" | "artifacts" | "info") => vt(() => { tab.value = id; });

export const visible = computed(() => {
  let list = sessions.value;
  if (agentFilter.value !== "all") list = list.filter((s) => s.agent === agentFilter.value);
  return list;
});

export async function boot() {
  if (!api.isAuthed()) { booting.value = false; authed.value = false; return; }
  try {
    const { pi, hermes } = await api.fetchAllSessions();
    const merged: Row[] = [
      ...pi.map((r) => ({ ...r, agent: "pi" as Agent })),
      ...hermes.map((r) => ({ ...r, agent: "hermes" as Agent })),
    ].sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || ""));
    sessions.value = merged;
    authed.value = true;
  } catch (e: any) {
    if (e instanceof api.AuthError) authed.value = false;
    else error.value = String(e?.message || e);
  } finally {
    booting.value = false;
  }
}

export async function doLogin(email: string, pw: string) {
  await api.login(email, pw);
  authed.value = true;
  booting.value = true;
  await boot();
}

export function doLogout() { api.logout(); authed.value = false; sessions.value = []; }

export const searchTools = signal(false);

export async function runSearch() {
  const term = query.value.trim();
  if (!term) { searchResults.value = null; return; }
  searching.value = true;
  try { searchResults.value = await api.searchMessages(term, searchTools.value); }
  catch (e: any) { error.value = e?.message || String(e); }
  finally { searching.value = false; }
}

export async function openSession(row: Row, jumpEntry?: string) {
  vt(() => {
    selected.value = row;
    tab.value = "transcript";
    transcript.value = null;
    artifacts.value = null;
    media.value = [];
    openArtifact.value = null;
    loadingDetail.value = true;
  });
  try {
    const entries = await api.fetchTranscript(row.agent, row.fileId);
    transcript.value = row.agent === "pi" ? normalizePi(entries) : normalizeHermes(entries);
    pairTools(transcript.value as any);
    transcriptMeta.value = {
      title: sessionTitle(row), startedAt: row.startedAt || "", models: row.models || "",
    };
    api.artifactsFor(row.agent, row.sessionId)
      .then((a) => { artifacts.value = a; })
      .catch((e) => { artifacts.value = []; error.value = "artifacts failed: " + (e?.message || e); });
    api.mediaFor(row.agent, row.sessionId)
      .then((mm) => { media.value = mm; })
      .catch(() => { media.value = []; });
    if (jumpEntry) setTimeout(() =>
      document.getElementById(`e-${CSS.escape(jumpEntry)}`)?.scrollIntoView({ block: "center" }), 250);
  } catch (e: any) {
    error.value = e?.message || String(e);
  } finally {
    loadingDetail.value = false;
  }
}

export function sessionTitle(r: Row): string {
  if (r.title) return r.title;
  const cwd = r.cwd || r.slug || r.sessionId;
  const seg = String(cwd).split("/").filter(Boolean).pop();
  return seg || "session";
}

export async function exportSession(row: Row, kind: "gz" | "json") {
  if (kind === "gz") {
    const blob = await api.fetchBlob(row.agent, "bucket", row.fileId);
    download(blob, `${row.sessionId.slice(0, 24)}.jsonl.gz`);
    return;
  }
  const entries = await api.fetchTranscript(row.agent, row.fileId);
  download(new Blob([JSON.stringify(entries, null, 1)], { type: "application/json" }),
    `${row.sessionId.slice(0, 24)}.json`);
}

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function viewArtifact(agent: Agent, art: any, row: Row) {
  let text = "";
  let dataUrl: string | null = null;
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(art.path || "")) {
    const blob = await api.fetchBlob(agent, "artBucket", art.fileId);
    dataUrl = URL.createObjectURL(blob);
  } else if ((art.sizeBytes || 0) > 512 * 1024) text = "[file larger than 512 KB — use Download]";
  else text = await api.fetchArtifactText(agent, art.fileId);

  // Reconstruct what this session did to the file, then pick the best view.
  const ops = collectOps(transcript.value || [], art.path, row.cwd || "");
  const patches = ops.filter((o) => o.kind === "patch") as { kind: "patch"; old: string; new: string }[];
  const firstWrite = ops.find((o) => o.kind === "write");
  let diff: OpenArt["diff"] = null;
  let mode: OpenArt["mode"] = "file";
  if (firstWrite && patches.length) {
    const d = diffLines(firstWrite.content.split("\n"), text.split("\n"));
    if (d) { diff = collapse(d); mode = "diff"; }
  } else if (patches.length && !firstWrite) {
    mode = "hunks"; // file predates the session; no honest "before" exists
  }
  openArtifact.value = {
    path: art.path, text, diff, mode, dataUrl,
    patches: patches.map((p) => ({ old: p.old, new: p.new })),
  };
}
