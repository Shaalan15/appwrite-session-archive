import { h, Fragment } from "preact";
import { useEffect, useState } from "preact/hooks";
import * as api from "./api";
import type { ShareResult } from "./api";
import type { Agent } from "./config";
import { normalizePi, normalizeHermes, type TItem } from "./normalize";
import { pairTools, toolLabel, humanizeResult, hue, hueSoft, prettyArgs } from "./toolview";
import { collectOps, diffLines, collapse, type DiffLine } from "./diff";
import { Md } from "./md";
import { Skeleton } from "./Skeleton";
import { EXPIRY_OPTIONS, shareUrl, expiresAtIso, newToken } from "./share";
import { buildSnapshot, type Fetchers } from "./sharebuild";

const fmtDate = (iso?: string | null) => (iso || "").slice(0, 16).replace("T", " ");
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+/g, " ") + "…" : s.replace(/\s+/g, " "));

const fetchers: Fetchers = {
  transcript: (a, id) => api.fetchTranscript(a as Agent, id),
  artifactText: (a, id) => api.fetchArtifactText(a as Agent, id),
  mediaBlob: (_a, id) => api.fetchMediaBlob(id),
};

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

// ── guest view: #/s/<token> ─────────────────────────────────────────────

export function ShareView({ token }: { token: string }) {
  const [res, setRes] = useState<ShareResult | null | "error">(null);
  const [items, setItems] = useState<TItem[] | null>(null);
  useEffect(() => {
    let alive = true;
    setRes(null); setItems(null);
    api.resolveShare(token)
      .then((r) => {
        if (!alive) return;
        setRes(r);
        if (r.status === "ok") {
          const its = r.snapshot.agent === "pi" ? normalizePi(r.snapshot.entries) : normalizeHermes(r.snapshot.entries);
          pairTools(its as any);
          setItems(its);
        }
      })
      .catch(() => { if (alive) setRes("error"); });
    return () => { alive = false; };
  }, [token]);

  const card = (msg: string) => (
    <div class="h-screen grid place-items-center px-6">
      <div class="text-center space-y-2">
        <div class="font-display text-2xl font-semibold tracking-tight">History</div>
        <div class="text-parch-500 text-sm">{msg}</div>
      </div>
    </div>
  );
  if (res === null) return <div class="h-screen max-w-3xl mx-auto p-6"><Skeleton lines={8} /></div>;
  if (res === "error") return card("Could not reach the archive. Try reloading.");
  if (res.status !== "ok")
    return card(res.status === "expired" ? "This link has expired." : res.status === "notfound" ? "This link no longer works." : "That doesn’t look like a share link.");

  const snap = res.snapshot;
  const mediaBy = new Map<string, any[]>();
  {
    const seenFile = new Set<string>();
    const all = snap.media || [];
    for (const it of items || []) {
      if (!it.entryId) continue;
      const rows: any[] = [];
      for (const mm of all) {
        if (mm.entryId !== it.entryId || seenFile.has(mm.fileId)) continue;
        seenFile.add(mm.fileId);
        rows.push(mm);
      }
      if (rows.length) mediaBy.set(it.entryId, rows);
    }
  }
  return (
    <div class="h-screen flex flex-col max-w-4xl mx-auto w-full">
      <div class="px-4 pt-3 pb-2 border-b border-line">
        <div class="flex items-center gap-2">
          <span class={`inline-flex items-center gap-1.5 text-[11px] font-medium ${snap.agent === "pi" ? "text-pi" : "text-hermes"}`}>
            <span class={`size-1.5 rounded-full ${snap.agent === "pi" ? "bg-pi" : "bg-hermes"}`} />
            {snap.agent === "pi" ? "Pi" : "Hermes"}
          </span>
          <span class="font-display text-xl font-semibold tracking-tight truncate">{snap.title || snap.sessionId}</span>
        </div>
        <div class="flex flex-wrap gap-x-3 text-[11px] text-parch-500 mono mt-0.5">
          {snap.startedAt && <span>{fmtDate(snap.startedAt)}{snap.endedAt ? ` → ${fmtDate(snap.endedAt)}` : ""}</span>}
          <span>{res.expiresAt ? `link expires ${fmtDate(res.expiresAt)}` : "shared link"}</span>
        </div>
      </div>
      <div class="flex-1 overflow-y-auto p-4 min-w-0 fadein">
        {(items || []).map((it, i) => <Item key={i} it={it} idx={i} snap={snap} mediaList={it.entryId ? (mediaBy.get(it.entryId) || []) : []} />)}
        {(snap.artifacts || []).length > 0 && (
          <div class="mt-6 border-t border-line pt-3">
            <div class="text-[11px] uppercase tracking-wide text-parch-500 mb-2">Files ({snap.artifacts.length})</div>
            {snap.artifacts.map((a: any, i: number) => <Artifact key={i} a={a} items={items || []} cwd={snap.cwd || ""} />)}
          </div>
        )}
      </div>
    </div>
  );
}

function Item({ it, mediaList, snap, idx }: { it: TItem; mediaList: any[]; snap: any; idx: number }) {
  const label: Record<string, string> = { user: "You", assistant: "Assistant", tool: "Tool result", system: "Note" };
  const res = it.kind === "tool" && it.text ? humanizeResult(it.text) : null;
  if (!it.text && !it.parts && !it.tools.length && !(it.images || []).length && !mediaList.length) return null;
  return (
    <div class="cv mb-4">
      <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-parch-500 mb-1">
        <span class={`font-medium ${it.kind === "user" ? "text-brass" : ""}`}>{label[it.kind]}</span>
        {it.ts && <span class="mono">{fmtDate(it.ts)}</span>}
        {it.model && <span class="mono truncate max-w-[45vw] opacity-70">{it.model}</span>}
      </div>
      {it.kind === "tool" && res ? (
        <details class="group rounded-r border-l-2 pl-2" style={{ borderColor: hue(it.color) }}>
          <summary class="cursor-pointer text-[12px] text-parch-300 hover:text-parch-100 select-none transition-colors">
            <span class="inline-block px-1.5 py-px rounded text-[10.5px] font-semibold mr-1.5" style={{ background: hueSoft(it.color), color: hue(it.color) }}>output</span>
            {short(res.body, 72)}
          </summary>
          <pre class="mt-1 p-2 bg-ink-800 border border-line-soft rounded text-[11.5px] mono overflow-auto max-h-96 whitespace-pre-wrap break-all text-parch-300">{res.body}</pre>
        </details>
      ) : it.parts ? (
        <div class={it.kind === "user" ? "rounded-lg bg-ink-700/50 border border-line-soft px-3.5 py-2 text-parch-100" : ""}>
          {it.parts.map((p, j) => p.kind === "text" ? <Md key={j} text={p.s} /> : <PreviewInline key={j} path={p.s} snap={snap} />)}
        </div>
      ) : it.text && (
        it.kind === "user" ? <div class="rounded-lg bg-ink-700/50 border border-line-soft px-3.5 py-2 text-parch-100"><Md text={it.text} /></div>
        : it.kind === "system" ? <div class="italic text-parch-300 text-[13px] pre-wrap">{it.text}</div>
        : <Md text={it.text} />
      )}
      {(it.images || []).map((im, i) => (
        <a key={"i" + i} href={`data:${im.mime};base64,${im.data}`} target="_blank" rel="noreferrer">
          <img src={`data:${im.mime};base64,${im.data}`} alt="pasted" class="max-h-80 rounded border border-line my-1 hover:brightness-110" />
        </a>
      ))}
      {mediaList.map((mm, i) => <MediaInline key={i} mm={mm} />)}
      {it.tools.map((t, i) => (
        <details key={i} class="mt-1 rounded-r border-l-2 pl-2" style={{ borderColor: hue(t.color) }}>
          <summary class="cursor-pointer text-[12px] text-parch-300 hover:text-parch-100 select-none transition-colors">
            <span class="inline-block px-1.5 py-px rounded text-[10.5px] font-semibold mr-1.5 mono" style={{ background: hueSoft(t.color), color: hue(t.color) }}>{t.name}</span>
            {short(toolLabel(t.name, t.args), 80)}
          </summary>
          <pre class="mt-1 p-2 bg-ink-800 border border-line-soft rounded text-[11.5px] mono overflow-auto max-h-96 whitespace-pre-wrap break-all text-parch-100">{prettyArgs(t.name, t.args)}</pre>
        </details>
      ))}
    </div>
  );
}

function findArtifact(snap: any, path: string) {
  return (snap.artifacts || []).find((a: any) => a.path === path || String(a.path).endsWith(path) || path.endsWith(a.path));
}

function PreviewInline({ path, snap }: { path: string; snap: any }) {
  const [open, setOpen] = useState(false);
  const art = findArtifact(snap, path);
  const name = path.split("/").pop();
  if (!art || art.text == null) return <div class="my-1 text-[12px] text-parch-500">▦ widget <span class="mono">{name}</span> — file not in share</div>;
  return (
    <div class="my-2 rounded border border-line-soft overflow-hidden">
      <button onClick={() => setOpen(!open)} class="w-full flex items-center gap-2 px-2.5 py-1.5 bg-ink-700/60 text-[12px] text-parch-300 hover:text-parch-100 transition-colors">
        <span class="text-brass">{open ? "▾" : "▸"}</span>
        <span>▦ interactive widget: <span class="mono">{name}</span></span>
        <span class="ml-auto text-parch-500">{open ? "hide" : "show"}</span>
      </button>
      {open && <iframe sandbox="allow-scripts" srcdoc={art.text} class="w-full border-0" style={{ height: "480px", background: "var(--color-ink-800)" }} title={name} />}
    </div>
  );
}

function MediaInline({ mm }: { mm: any }) {
  if (!mm.dataUrl) return <div class="my-1 text-[12px] text-parch-500">📎 {mm.name} — too large to share</div>;
  if (mm.kind === "image") return <a href={mm.dataUrl} target="_blank" rel="noreferrer"><img src={mm.dataUrl} alt={mm.name} class="max-h-80 rounded border border-line my-1 hover:brightness-110" /></a>;
  if (mm.kind === "audio") return (
    <div class="my-1 flex items-center gap-2 bg-ink-800 border border-line-soft rounded px-2 py-1.5 w-fit max-w-full">
      <span class="text-parch-500 text-[12px] shrink-0">🎤</span>
      <audio controls preload="none" src={mm.dataUrl} class="h-8 w-72 max-w-full" />
      <a href={mm.dataUrl} download={mm.name} class="text-[11px] text-parch-500 hover:text-brass shrink-0">↓</a>
    </div>
  );
  return <a href={mm.dataUrl} download={mm.name} class="inline-flex items-center gap-1.5 my-1 px-2 py-1 rounded bg-ink-800 border border-line-soft text-[12px] mono text-parch-300 hover:text-brass">📎 {mm.name}</a>;
}

function Artifact({ a, items, cwd }: { a: any; items: TItem[]; cwd: string }) {
  const [open, setOpen] = useState(false);
  const ops = collectOps(items, a.path, cwd);
  const patches = ops.filter((o) => o.kind === "patch") as { kind: "patch"; old: string; new: string }[];
  const firstWrite = ops.find((o) => o.kind === "write");
  const diff = a.text != null && firstWrite && patches.length ? collapse(diffLines((firstWrite as any).content.split("\n"), a.text.split("\n")) || []) : null;
  return (
    <div class="cv border-b border-line-soft">
      <button onClick={() => setOpen(!open)} class="w-full flex items-center gap-2 px-1 py-1.5 text-left hover:bg-ink-700 transition-colors rounded">
        <span class="text-brass text-[11px]">{open ? "▾" : "▸"}</span>
        <span class="mono text-[12px] text-parch-100 truncate">{a.path.split("/").pop()}</span>
        <span class="text-[10px] text-parch-500">{a.op} · {a.source}{a.sizeBytes != null ? ` · ${a.sizeBytes} B` : ""}</span>
      </button>
      {open && a.dataUrl && <img src={a.dataUrl} alt={a.path} class="max-h-[32rem] rounded border border-line mx-2 mb-2" />}
      {open && !a.dataUrl && a.text == null && <div class="px-2 pb-2 text-[12px] text-parch-500">file too large to share</div>}
      {open && !a.dataUrl && a.text != null && (diff && diff.length ? (
        <div class="px-2 pb-2 text-[12px] mono overflow-auto max-h-[32rem]">
          {diff.map((l, i) => l.t === "gap"
            ? <div key={i} class="py-0.5 text-[11px] text-parch-500">⋯ {l.n} unchanged</div>
            : <div key={i} class={`whitespace-pre-wrap break-all ${l.t === "add" ? "text-add-fg" : l.t === "del" ? "text-del-fg" : "text-parch-300"}`}>{l.t === "add" ? "+ " : l.t === "del" ? "− " : "  "}{l.s}</div>)}
        </div>
      ) : <pre class="px-2 pb-2 text-[12px] mono whitespace-pre-wrap break-all text-parch-100 max-h-[32rem] overflow-auto">{a.text}</pre>)}
    </div>
  );
}

// ── owner: create dialog ────────────────────────────────────────────────

export function ShareDialog({ row, artifacts, media, onClose }: { row: any; artifacts: any[]; media: any[]; onClose: () => void }) {
  const [sel, setSel] = useState(2); // default: 7 days
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [url, setUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const create = async () => {
    setBusy(true); setErr("");
    try {
      const t = newToken();
      await api.createShareFile(t, await buildSnapshot(row, artifacts, media, fetchers));
      await api.createShareRow(t, { agent: row.agent, sessionId: row.sessionId, title: row.title || "", expiresAt: expiresAtIso(EXPIRY_OPTIONS[sel].ms) });
      setUrl(shareUrl(t));
    } catch (e: any) { setErr(e?.message || String(e)); }
    setBusy(false);
  };
  const doCopy = async () => { if (await copy(url)) { setCopied(true); setTimeout(() => setCopied(false), 1200); } };
  return (
    <div class="fixed inset-0 z-[60] bg-black/60 grid place-items-center p-4" onClick={onClose}>
      <div class="w-[26rem] max-w-full bg-ink-700 border border-line rounded-lg p-4 space-y-3 shadow-[0_8px_30px_rgba(0,0,0,.35)]" onClick={(e) => e.stopPropagation()}>
        <div class="font-display text-lg font-semibold tracking-tight">Share this chat</div>
        <div class="text-[12px] text-parch-500 mono truncate">{row.title || row.sessionId}</div>
        {!url ? (
          <>
            <label class="block text-[12px] text-parch-300">Link expires
              <select value={sel} onChange={(e: any) => setSel(Number(e.target.value))}
                class="mt-1 w-full bg-ink-900 border border-line rounded px-2 py-1.5 outline-none focus:border-brass text-[13px]">
                {EXPIRY_OPTIONS.map((o, i) => <option key={o.label} value={i}>{o.label}</option>)}
              </select>
            </label>
            {err && <div class="text-alert text-xs">{err}</div>}
            <button onClick={create} disabled={busy} class="w-full bg-brass hover:brightness-110 text-ink-900 font-semibold disabled:opacity-50 rounded py-2 transition-colors">
              {busy ? "Creating…" : "Create link"}
            </button>
          </>
        ) : (
          <div class="space-y-2">
            <input readonly value={url} onFocus={(e: any) => e.target.select()} class="w-full bg-ink-900 border border-line rounded px-2 py-1.5 mono text-[11.5px] outline-none focus:border-brass" />
            <button onClick={doCopy} class="w-full bg-ink-600 hover:bg-line text-parch-100 rounded py-1.5 text-[12px] transition-colors">{copied ? "✓ copied" : "copy link"}</button>
            <div class="text-[11px] text-parch-500">Anyone with this link can read this snapshot. Manage links from the rail.</div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── owner: manage panel ─────────────────────────────────────────────────

export function SharesPanel({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [copiedId, setCopiedId] = useState("");
  const refresh = () => api.listShares().then(setRows).catch(() => setRows([]));
  useEffect(() => { refresh(); }, []);
  const revoke = async (token: string) => {
    if (!confirm("Revoke this link? It stops working immediately.")) return;
    try { await api.deleteShare(token); refresh(); } catch (e: any) { alert(e?.message || String(e)); }
  };
  const doCopy = async (token: string) => { if (await copy(shareUrl(token))) { setCopiedId(token); setTimeout(() => setCopiedId(""), 1200); } };
  return (
    <div class="fixed inset-0 z-[60] bg-black/60 grid place-items-center p-4" onClick={onClose}>
      <div class="w-[34rem] max-w-full max-h-[80vh] overflow-y-auto bg-ink-700 border border-line rounded-lg shadow-[0_8px_30px_rgba(0,0,0,.35)]" onClick={(e) => e.stopPropagation()}>
        <div class="sticky top-0 bg-ink-700 px-4 pt-3 pb-2 border-b border-line flex items-center gap-2">
          <span class="font-display text-lg font-semibold tracking-tight">Share links</span>
          <button onClick={onClose} class="ml-auto text-parch-500 hover:text-parch-100 text-[14px]" aria-label="Close">✕</button>
        </div>
        {!rows && <div class="p-4"><Skeleton lines={4} /></div>}
        {rows && !rows.length && <div class="p-4 text-parch-500 text-sm">No active links. Open a chat and press Share.</div>}
        {rows?.map((r) => {
          const expired = r.expiresAt && new Date(r.expiresAt) <= new Date();
          return (
            <div key={r.$id} class="cv px-4 py-2.5 border-b border-line-soft flex items-center gap-2">
              <div class="min-w-0 flex-1">
                <div class="text-[13px] text-parch-100 truncate">{r.title || r.sessionId}</div>
                <div class="text-[11px] text-parch-500 mono">
                  {r.agent} · created {fmtDate(r.$createdAt)} · {expired ? <span class="text-alert">EXPIRED</span> : r.expiresAt ? `expires ${fmtDate(r.expiresAt)}` : "no expiry"}
                </div>
              </div>
              <button onClick={() => doCopy(r.$id)} class="text-[11px] px-2 py-1 rounded bg-ink-600 hover:bg-line text-parch-300 hover:text-parch-100 transition-colors shrink-0">{copiedId === r.$id ? "✓" : "copy"}</button>
              <button onClick={() => revoke(r.$id)} class="text-[11px] px-2 py-1 rounded bg-ink-600 hover:bg-del-bg text-parch-300 hover:text-del-fg transition-colors shrink-0">revoke</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
