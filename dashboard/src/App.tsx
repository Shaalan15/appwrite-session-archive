import { h, Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import * as S from "./store";
import * as api from "./api";
import { sessionTitle } from "./store";
import type { TItem } from "./normalize";
import type { Agent } from "./config";
import { Skeleton } from "./Skeleton";
import { toolLabel, humanizeResult, hue, hueSoft } from "./toolview";
import { Md } from "./md";
import { parseShareRoute } from "./share";
import { ShareView, ShareDialog, SharesPanel } from "./Share";

/** Structured, labeled rendering of a tool call's arguments. */
function ArgsBlock({ argsRaw }: { argsRaw: string }) {
  let a: any = null;
  try { a = JSON.parse(argsRaw); } catch {}
  if (!a || typeof a !== "object" || Array.isArray(a))
    return <pre class="mt-1 p-2 bg-ink-800 border border-line-soft rounded text-[11.5px] mono overflow-auto max-h-96 whitespace-pre-wrap break-all text-parch-300">{argsRaw}</pre>;
  return (
    <div class="mt-1 space-y-1.5">
      {Object.entries(a).map(([k, v]) => {
        const s = typeof v === "string" ? v : JSON.stringify(v);
        const isCode = typeof v === "string" && (v.length > 100 || k === "code" || k === "command" || k === "cmd" || k === "content");
        return isCode ? (
          <div key={k}>
            <div class="text-[10.5px] uppercase tracking-wide text-parch-500">{k}</div>
            <pre class="mt-0.5 p-2 bg-ink-800 border border-line-soft rounded text-[11.5px] mono overflow-auto max-h-96 whitespace-pre-wrap break-all text-parch-100">{v}</pre>
          </div>
        ) : (
          <div key={k} class="text-[12px]">
            <span class="text-parch-500">{k}: </span>
            <span class="mono text-parch-100 break-all">{short(s, 200)}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── themes ──────────────────────────────────────────────────────────────
const THEMES = [
  { id: "archive", label: "Archive reading room", dot: "#C9A227" },
  { id: "paper", label: "Paper light", dot: "#8F6318" },
] as const;

function applyTheme(id: string) {
  document.documentElement.dataset.theme = id;
  S.theme.value = id;
  try { localStorage.setItem("hist.theme", id); } catch {}
}

function ThemePicker() {
  const current = document.documentElement.dataset.theme || "archive";
  return (
    <span class="flex items-center gap-1.5 ml-auto" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <button key={t.id} title={t.label} role="radio" aria-checked={current === t.id}
          onClick={() => applyTheme(t.id)}
          class={`size-3 rounded-full border transition-transform hover:scale-125 ${current === t.id ? "border-parch-100 scale-110" : "border-line"}`}
          style={{ background: t.dot }} />
      ))}
    </span>
  );
}

// ── atoms ───────────────────────────────────────────────────────────────
const Badge = ({ agent }: { agent: Agent }) => (
  <span class={`inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 ${agent === "pi" ? "text-pi" : "text-hermes"}`}>
    <span class={`size-1.5 rounded-full ${agent === "pi" ? "bg-pi" : "bg-hermes"}`} />
    {agent === "pi" ? "Pi" : "Hermes"}
  </span>
);

const fmtDate = (iso?: string) => (iso || "").slice(0, 16).replace("T", " ");
const fmtDur = (m?: number) => m == null ? "" : m < 1 ? "<1m" : m < 90 ? `${Math.round(m)}m` : `${Math.floor(m / 60)}h ${Math.round(m % 60)}m`;
const proj = (cwd?: string) => !cwd ? "" : cwd === "/home/shaalan" ? "~" : cwd.replace(/^\/home\/shaalan\/?/, "").split("/").slice(-2).join("/");
const fmtNum = (n?: number) => (n == null ? "–" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));
const Meta = ({ children }: any) => <span class="flex gap-3 text-[11px] text-parch-500 mt-0.5">{children}</span>;

// ── login ───────────────────────────────────────────────────────────────
function Login() {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (e: Event) => {
    e.preventDefault(); setBusy(true); setErr("");
    try { await S.doLogin(email, pw); } catch (x: any) { setErr(x?.message || String(x)); }
    setBusy(false);
  };
  return (
    <div class="h-screen grid place-items-center bg-ink-900">
      <form onSubmit={go} class="w-80 space-y-3 bg-ink-700 border border-line rounded-lg p-6 shadow-[0_8px_30px_rgba(0,0,0,.35)]">
        <div class="font-display text-2xl font-semibold tracking-tight">History</div>
        <div class="text-[12px] text-parch-500 -mt-2">Every chat, every file, from Pi and Hermes.</div>
        <input class="w-full bg-ink-900 border border-line rounded px-3 py-2 outline-none focus:border-brass"
          type="email" value={email} onInput={(e: any) => setEmail(e.target.value)} placeholder="Email" autoFocus />
        <input class="w-full bg-ink-900 border border-line rounded px-3 py-2 outline-none focus:border-brass"
          type="password" value={pw} onInput={(e: any) => setPw(e.target.value)} placeholder="Password" />
        {err && <div class="text-alert text-xs">{err}</div>}
        <button disabled={busy} class="w-full bg-brass hover:brightness-110 text-ink-900 font-semibold disabled:opacity-50 rounded py-2 transition-colors">
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

// ── rail ────────────────────────────────────────────────────────────────
function Stats() {
  const ss = S.sessions.value;
  const msgs = ss.reduce((a, s) => a + (s.messageCount || 0), 0);
  const cost = ss.reduce((a, s) => a + (Number(s.totalCost) || 0), 0);
  const tok = ss.reduce((a, s) => a + (s.totalInput || 0) + (s.totalOutput || 0), 0);
  const cache = ss.reduce((a, s) => a + (s.cacheRead || 0) + (s.cacheWrite || 0), 0);
  const cell = (v: string, l: string) => (
    <div><div class="font-display text-[15px] font-semibold text-parch-100">{v}</div><div class="text-parch-500">{l}</div></div>
  );
  return (
    <div class="grid grid-cols-5 gap-1 text-center text-[11px] px-3 py-2 border-b border-line-soft bg-ink-800">
      {cell(String(ss.length), "chats")}{cell(fmtNum(msgs), "msgs")}{cell(fmtNum(tok), "tokens")}{cell(fmtNum(cache), "cache")}{cell("$" + cost.toFixed(2), "cost")}
    </div>
  );
}

function SessionList() {
  if (S.searching.value) return <div class="p-4 text-parch-500 text-sm">Searching…</div>;
  const results = S.searchResults.value;
  const list = results ?? S.visible.value;
  return (
    <div class="flex-1 overflow-y-auto">
      {list.map((r: any) =>
        results ? (
          <button key={r.$id} onClick={() => {
            const row = S.sessions.value.find((x) => x.sessionId === r.sessionId);
            if (row) { S.setVtDir("fade"); S.openSession(row, r.entryId); S.drawerOpen.value = false; }
          }}
            class="cv block w-full text-left px-3 py-2.5 md:py-2 border-b border-line-soft hover:bg-ink-700 transition-colors duration-120">
            <div class="text-[12px] text-parch-100 mono truncate">{(r.text || "").replace(/^::[\w-]+\{[^}\n]*\}[ \t]*$/gm, "").replace(/\*\*|__|`/g, "").trim().slice(0, 90)}</div>
            <Meta><span>{fmtDate(r.timestamp)}</span><span>{r.role || r.type}</span></Meta>
          </button>
        ) : (
          <button key={r.agent + r.sessionId} onClick={() => { S.setVtDir("fade"); S.openSession(r); S.drawerOpen.value = false; }}
            class={`cv block w-full text-left px-3 py-2.5 md:py-2 border-b border-line-soft hover:bg-ink-700 transition-colors duration-120 ${
              S.selected.value === r ? "bg-ink-600 border-l-2 border-l-brass pl-[10px]" : ""}`}>
            <div class="flex items-center gap-2">
              <Badge agent={r.agent} />
              <span class="truncate font-display text-[14.5px] font-medium text-parch-100">{sessionTitle(r)}</span>
            </div>
            <Meta>
              <span>{fmtDate(r.startedAt)}</span>
              {r.durationMin != null && <span>{fmtDur(r.durationMin)}</span>}
              <span>{r.messageCount ?? "–"} msgs</span>
              <span class="hidden md:inline">{r.toolCallCount ?? "–"} tools</span>
              {proj(r.cwd) && <span class="truncate hidden md:inline">{proj(r.cwd)}</span>}
              {(r.endReason && r.endReason !== "null") ? <span class="hidden md:inline">{r.endReason}</span> : null}
            </Meta>
          </button>
        ))}
      {!list.length && (
        <div class="p-4 text-parch-500 text-sm">
          {results ? "No chats mention that. Try another phrase." : "The archive is quiet. End a chat in Pi or Hermes and it appears here."}
        </div>
      )}
    </div>
  );
}

// ── transcript ──────────────────────────────────────────────────────────
const jumpId = (it: TItem, i: number) => it.entryId ? `e-${it.entryId}` : `i-${i}`;

/** Fullscreen image lightbox — opens in-app, closes via X, Esc, or backdrop click. */
function Lightbox() {
  const lb = S.lightbox.value;
  if (!lb) return null;
  const close = () => { S.lightbox.value = null; };
  return (
    <div class="fixed inset-0 z-[60] bg-black/85 grid place-items-center p-4" onClick={close}>
      <button onClick={close} aria-label="Close" autoFocus
        class="absolute top-3 right-4 text-3xl leading-none text-parch-100 hover:text-brass transition-colors">×</button>
      {lb.name && <div class="absolute top-4 left-1/2 -translate-x-1/2 text-[12px] mono text-parch-300 bg-ink-900/80 border border-line-soft px-3 py-1 rounded max-w-[80vw] truncate">{lb.name}</div>}
      <img src={lb.src} alt={lb.name || ""} onClick={(e) => e.stopPropagation()}
        class="max-h-[90vh] max-w-[92vw] rounded-lg shadow-[0_10px_60px_rgba(0,0,0,.6)]" />
    </div>
  );
}

/** Your-message outline: brass ticks for user inputs only. Hover or touch
 *  expands the strip; sliding along it snaps the transcript between messages. */
function Minimap({ items }: { items: TItem[] }) {
  const [geo, setGeo] = useState({ top: 0, h: 100 });
  const [cur, setCur] = useState(-1);
  const [ticks, setTicks] = useState<{ pct: number; idx: number }[]>([]);
  const [active, setActive] = useState(false);
  const scrub = useRef(-1);
  useEffect(() => {
    const sc = document.getElementById("tscroller");
    if (!sc) return;
    const compute = () => {
      // rank-based placement: evenly distributed so every tick stays individually
      // clickable even when two messages sit close together in the document
      const users = items.map((it, i) => ({ it, i })).filter((x) => x.it.kind === "user");
      setTicks(users.map((x, rank) => ({
        idx: x.i,
        pct: users.length > 1 ? (rank / (users.length - 1)) * 100 : 0,
      })));
    };
    compute();
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const st = sc.scrollTop, sh = sc.scrollHeight || 1, ch = sc.clientHeight;
        setGeo({ top: (st / sh) * 100, h: Math.min(100, (ch / sh) * 100) });
        const sct = sc.getBoundingClientRect().top;
        let c = -1;
        items.forEach((it, i) => {
          if (it.kind !== "user") return;
          const el = document.getElementById(jumpId(it, i));
          if (el && el.getBoundingClientRect().top <= sct + 90) c = i;
        });
        setCur(c);
      });
    };
    sc.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => { sc.removeEventListener("scroll", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, [items]);
  if (ticks.length < 2) return null;

  const jumpTo = (idx: number) => {
    if (idx < 0 || idx === scrub.current) return;
    scrub.current = idx;
    document.getElementById(jumpId(items[idx], idx))?.scrollIntoView({ block: "start" });
  };
  const pctAt = (e: any) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100));
  };
  const nearest = (pct: number) => {
    let best = -1, bd = Infinity;
    for (const t of ticks) { const d = Math.abs(t.pct - pct); if (d < bd) { bd = d; best = t.idx; } }
    return best;
  };
  return (
    <div aria-label="Your messages outline"
      class={`absolute top-2 bottom-2 right-0 z-10 cursor-pointer transition-[width] duration-150 ${active ? "w-12" : "w-7 md:w-5"}`}
      style={{ touchAction: "none" }}
      onPointerEnter={() => setActive(true)}
      onPointerLeave={() => { if (scrub.current < 0) setActive(false); }}
      onPointerDown={(e: any) => {
        setActive(true); scrub.current = -1;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
        jumpTo(nearest(pctAt(e)));
      }}
      onPointerMove={(e: any) => { if (scrub.current >= 0) jumpTo(nearest(pctAt(e))); }}
      onPointerUp={(e: any) => { scrub.current = -1; try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {} }}
      onPointerCancel={() => { scrub.current = -1; }}
    >
      {ticks.map((tk) => (
        <div key={tk.idx} class={`absolute rounded-full transition-all duration-150 ${active ? "left-1.5 right-1.5" : "right-2 w-1.5"}`}
          style={{ top: `${tk.pct}%`, height: active ? 8 : 6,
            background: "var(--color-brass)", opacity: tk.idx === cur ? 1 : 0.55,
            boxShadow: tk.idx === cur ? "0 0 6px var(--color-brass)" : "none" }} />
      ))}
      <div class="absolute right-1 w-3 rounded-sm border border-brass/60 pointer-events-none"
        style={{ top: `${geo.top}%`, height: `${Math.max(2, geo.h)}%` }} />
    </div>
  );
}
/** Interactive widget previews: ::preview{file=...} resolved against archived artifacts,
 *  rendered inline where the directive appeared, themed with the dashboard's palette. */
function PreviewCard({ path, agent }: { path: string; agent: Agent }) {
  const [open, setOpen] = useState(true);
  const [raw, setRaw] = useState<string | null | undefined>(undefined);
  const [h, setH] = useState(480);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const art = (S.artifacts.value || []).find((a: any) => a.path === path || String(a.path).endsWith(path) || path.endsWith(a.path));
  const name = path.split("/").pop();
  useEffect(() => {
    if (art && raw === undefined)
      api.fetchArtifactText(agent, art.fileId).then((t) => setRaw(t)).catch(() => setRaw(null));
  }, [art]);
  const toggle = () => setOpen((o: boolean) => !o);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (frame.current && e.source === frame.current.contentWindow && e.data && typeof e.data.__histH === "number")
        setH(Math.max(240, Math.min(2400, e.data.__histH + 10)));
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);
  // parent-side measurement: sandboxed frames don't reliably report, so probe a
  // scriptless copy at the real width in a hidden non-sandboxed iframe
  useEffect(() => {
    if (!open || !raw || !frame.current) return;
    const width = Math.max(200, Math.round(frame.current.getBoundingClientRect().width));
    const m = document.createElement("iframe");
    m.setAttribute("aria-hidden", "true");
    m.style.cssText = `position:fixed;left:-9999px;top:0;width:${width}px;height:100px;visibility:hidden`;
    m.srcdoc = raw.replace(/<script[\s\S]*?<\/script>/gi, "");
    m.onload = () => setTimeout(() => {
      try {
        const b = m.contentDocument?.body;
        if (b) setH(Math.max(240, Math.min(2400, Math.max(b.scrollHeight, b.offsetHeight) + 12)));
      } catch {}
      m.remove();
    }, 200);
    document.body.appendChild(m);
    return () => m.remove();
  }, [open, raw]);
  if (!art) return <div class="my-1 text-[12px] text-parch-500">▦ widget <span class="mono">{name}</span> — file not in archive</div>;
  const themed = (src: string) => {
    S.theme.value; // recompute when the dashboard theme changes
    const cs = getComputedStyle(document.documentElement);
    const g = (n: string, fb: string) => cs.getPropertyValue(n).trim() || fb;
    const inject = `<style>:root{--foreground:${g("--color-parch-100", "#e8e0d0")};--muted-foreground:${g("--color-parch-500", "#9a8f7d")};`
      + `--card:${g("--color-ink-800", "#221e19")};--border:${g("--color-line", "#3a342b")};--accent:${g("--color-brass", "#c8a24a")};`
      + `color-scheme:dark}body{background:${g("--color-ink-800", "#221e19")};color:${g("--color-parch-100", "#e8e0d0")};`
      + `font-family:ui-sans-serif,system-ui,sans-serif}</style>`
      + `<script>(function(){`
      + `function fix(){document.querySelectorAll("svg[viewBox]").forEach(function(s){var v=(s.getAttribute("viewBox")||"").split(/[\\s,]+/);`
      + `if(v.length===4&&v[2]>0&&v[3]>0){s.style.width="100%";s.style.height="auto";s.style.aspectRatio=v[2]+" / "+v[3];}});}`
      + `function p(){fix();try{var b=document.body;if(!b)return;var h=Math.max(b.scrollHeight,b.offsetHeight);`
      + `if(h>60)parent.postMessage({__histH:h},"*")}catch(e){}}`
      + `function boot(){p();new ResizeObserver(p).observe(document.body);setTimeout(p,300);setTimeout(p,1200)}`
      + `if(document.body)boot();else addEventListener("DOMContentLoaded",boot);addEventListener("load",p);addEventListener("resize",p)})();</script>`;
    if (/<head>/i.test(src)) return src.replace(/<head>/i, "<head>" + inject);
    if (/<html[^>]*>/i.test(src)) return src.replace(/<html[^>]*>/i, (m) => m + "<head>" + inject + "</head>");
    return inject + src;
  };
  return (
    <div class="my-2 rounded border border-line-soft overflow-hidden">
      <button onClick={toggle} class="w-full flex items-center gap-2 px-2.5 py-1.5 bg-ink-700/60 text-[12px] text-parch-300 hover:text-parch-100 transition-colors">
        <span class="text-brass">{open ? "▾" : "▸"}</span>
        <span>▦ interactive widget: <span class="mono">{name}</span></span>
        <span class="ml-auto text-parch-500">{open ? "hide" : "show"}</span>
      </button>
      {open && raw === undefined && <div class="p-3 text-[12px] text-parch-500">loading…</div>}
      {open && raw === null && <div class="p-3 text-[12px] text-parch-500">could not load the file</div>}
      {open && raw && <iframe ref={frame} sandbox="allow-scripts" srcdoc={themed(raw)} class="w-full border-0"
        style={{ height: `${h}px`, background: "var(--color-ink-800)" }} title={name} />}
    </div>
  );
}

function MediaView({ mm }: { mm: any }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let alive = true, objectUrl = "";
    import("./api").then((api) => api.fetchMediaBlob(mm.fileId)
      .then((b) => { objectUrl = URL.createObjectURL(b); if (alive) setUrl(objectUrl); })
      .catch(() => {}));
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [mm.fileId]);
  if (!url) return <div class="skel my-1" style={{ height: mm.kind === "image" ? "10rem" : "2.4rem", width: mm.kind === "image" ? "16rem" : "22rem" }} />;
  if (mm.kind === "image") return <img src={url} alt={mm.name} onClick={() => (S.lightbox.value = { src: url, name: mm.name })} class="max-h-80 rounded border border-line my-1 cursor-zoom-in hover:brightness-110" />;
  if (mm.kind === "audio") return (
    <div class="my-1 flex items-center gap-2 bg-ink-800 border border-line-soft rounded px-2 py-1.5 w-fit max-w-full">
      <span class="text-parch-500 text-[12px] shrink-0">🎤</span>
      <audio controls preload="none" src={url} class="h-8 w-72 max-w-full" />
      <a href={url} download={mm.name} class="text-[11px] text-parch-500 hover:text-brass shrink-0">↓</a>
    </div>
  );
  return <a href={url} download={mm.name} class="inline-flex items-center gap-1.5 my-1 px-2 py-1 rounded bg-ink-800 border border-line-soft text-[12px] mono text-parch-300 hover:text-brass">📎 {mm.name}</a>;
}

function Item({ it, mediaList, idx, agent }: { it: TItem; mediaList: any[]; idx: number; agent: Agent }) {
  const label: Record<string, string> = { user: "You", assistant: "Assistant", tool: "Tool result", system: "Note" };
  const res = it.kind === "tool" && it.text ? humanizeResult(it.text) : null;
  // skip turns with nothing to show (e.g. Pi tool-call-less assistant stubs)
  if (!it.text && !it.parts && !it.tools.length && !(it.images || []).length && !mediaList.length) return null;
  return (
    <div id={jumpId(it, idx)} class="cv mb-4">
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
          {it.parts.map((p, j) => p.kind === "text" ? <Md key={j} text={p.s} /> : <PreviewCard key={j} path={p.s} agent={agent} />)}
        </div>
      ) : it.text && (
        it.kind === "user" ? <div class="rounded-lg bg-ink-700/50 border border-line-soft px-3.5 py-2 text-parch-100"><Md text={it.text} /></div>
        : it.kind === "system" ? <div class="italic text-parch-300 text-[13px] pre-wrap">{it.text}</div>
        : <Md text={it.text} />
      )}
      {(it.images || []).map((im, i) => {
        const src = `data:${im.mime};base64,${im.data}`;
        return <img key={"i" + i} src={src} alt="pasted" onClick={() => (S.lightbox.value = { src })} class="max-h-80 rounded border border-line my-1 cursor-zoom-in hover:brightness-110" />;
      })}
      {mediaList.map((mm) => <MediaView key={mm.$id} mm={mm} />)}
      {(it.refs || []).length && !mediaList.length && !(it.images || []).length && it.kind !== "tool" ? (
        <div class="flex flex-wrap gap-1.5 my-1">
          {[...new Set(it.refs!)].map((n) => (
            <span key={n} class="inline-flex items-center gap-1 px-2 py-1 rounded bg-ink-800 border border-line-soft text-[11.5px] mono text-parch-500">📎 {n} — not archived</span>
          ))}
        </div>
      ) : null}
      {it.tools.map((t, i) => (
        <details key={i} class="mt-1 rounded-r border-l-2 pl-2" style={{ borderColor: hue(t.color) }}>
          <summary class="cursor-pointer text-[12px] text-parch-300 hover:text-parch-100 select-none transition-colors">
            <span class="inline-block px-1.5 py-px rounded text-[10.5px] font-semibold mr-1.5 mono" style={{ background: hueSoft(t.color), color: hue(t.color) }}>{t.name}</span>
            {short(toolLabel(t.name, t.args), 80)}
          </summary>
          <div class="mb-1"><ArgsBlock argsRaw={t.args} /></div>
        </details>
      ))}
    </div>
  );
}

const short = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+/g, " ") + "…" : s.replace(/\s+/g, " "));

// ── detail ──────────────────────────────────────────────────────────────
function Detail() {
  const row = S.selected.value;
  const [sharing, setSharing] = useState(false);
  // map media to messages in document order; a file quoted again later (e.g. an
  // assistant reply repeating the user's voice-message MEDIA line) renders only once
  const mediaBy = new Map<string, any[]>();
  {
    const seenFile = new Set<string>();
    const all = S.media.value || [];
    for (const it of S.transcript.value || []) {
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
  if (!row) return (
    <div class="flex-1 flex flex-col min-w-0">
      <div class="px-4 pt-3 pb-3 border-b border-line flex items-center gap-2">
        <button onClick={() => (S.drawerOpen.value = true)} title="Chats"
          class="md:hidden grid place-items-center size-8 rounded border border-line text-parch-300 shrink-0">☰</button>
        <span class="text-parch-500 text-sm">No chat selected</span>
      </div>
      <div class="flex-1 grid place-items-center text-parch-500 px-6 text-center">
        Pick a chat from the list<span class="hidden md:inline"> — or press <span class="mono text-brass">j</span></span>
      </div>
    </div>
  );
  const Tab = ({ id, label }: { id: "transcript" | "artifacts" | "info"; label: string }) => (
    <button onClick={() => S.setTab(id)}
      class={`px-3 py-2 md:py-1.5 text-sm border-b-2 transition-colors duration-120 ${S.tab.value === id ? "border-brass text-parch-100" : "border-transparent text-parch-500 hover:text-parch-300"}`}>
      {label}{id === "artifacts" && S.artifacts.value ? ` (${S.artifacts.value.length})` : ""}
    </button>
  );
  return (
    <div class="flex-1 flex flex-col min-w-0">
      <div class="px-4 pt-3 border-b border-line">
        <div class="flex items-center gap-2">
          <button onClick={() => (S.drawerOpen.value = true)} title="Chats"
            class="md:hidden grid place-items-center size-8 rounded border border-line text-parch-300 shrink-0">☰</button>
          <Badge agent={row.agent} />
          <span class="font-display text-xl font-semibold tracking-tight truncate">{sessionTitle(row)}</span>
          <span class="ml-auto flex gap-1 shrink-0">
            <button onClick={() => setSharing(true)} class="text-[11px] px-2 py-1 rounded bg-ink-600 hover:bg-line text-brass transition-colors">share</button>
            <button onClick={() => S.exportSession(row, "gz")} class="text-[11px] px-2 py-1 rounded bg-ink-600 hover:bg-line text-parch-300 hover:text-parch-100 transition-colors">↓ .jsonl.gz</button>
            <button onClick={() => S.exportSession(row, "json")} class="text-[11px] px-2 py-1 rounded bg-ink-600 hover:bg-line text-parch-300 hover:text-parch-100 transition-colors">↓ .json</button>
          </span>
        </div>
        <div class="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-parch-500 mono mt-1">
          <span>{row.cwd || row.slug || ""}</span>
          <span>{fmtDate(row.startedAt)}{row.endedAt ? ` → ${fmtDate(row.endedAt)}` : ""}</span>
          {row.durationMin != null && <span>{fmtDur(row.durationMin)}</span>}
          {row.apiCallCount != null && <span>{row.apiCallCount} api</span>}
          {row.cacheRead ? <span>{fmtNum(row.cacheRead)} cache rd</span> : null}
          {row.endReason ? <span>{row.endReason}</span> : null}
          <span>rev {row.revision ?? "–"}</span>
          <span>{fmtNum(row.gzSizeBytes)} gz</span>
        </div>
        <div class="flex gap-1 mt-2">
          <Tab id="transcript" label="Transcript" />
          <Tab id="artifacts" label="Artifacts" />
          <Tab id="info" label="Info" />
        </div>
      </div>
      {sharing && <ShareDialog row={row} artifacts={S.artifacts.value || []} media={[...new Map((S.media.value || []).map((m: any) => [m.fileId, m])).values()]} onClose={() => setSharing(false)} />}
      <div class="flex-1 relative min-w-0 min-h-0">
        <div id="tscroller" key={row.sessionId} class="h-full overflow-y-auto p-4 pr-8 md:pr-6 min-w-0 fadein">
          {S.loadingDetail.value && <Skeleton lines={8} />}
          {!S.loadingDetail.value && S.tab.value === "transcript" && (S.transcript.value || []).map((it, i) => (
            <Item key={i} it={it} idx={i} agent={row.agent} mediaList={it.entryId ? (mediaBy.get(it.entryId) || []) : []} />
          ))}
          {!S.loadingDetail.value && S.tab.value === "artifacts" && <Artifacts row={row} />}
          {!S.loadingDetail.value && S.tab.value === "info" && <Info row={row} />}
        </div>
        {!S.loadingDetail.value && S.tab.value === "transcript" && <Minimap items={S.transcript.value || []} />}
      </div>
    </div>
  );
}

// ── artifacts + diff ────────────────────────────────────────────────────
function DiffView({ lines }: { lines: NonNullable<S.OpenArt["diff"]> }) {
  let oldNo = 0, newNo = 0;
  return (
    <div class="flex-1 overflow-auto text-[12px] mono">
      {lines.map((l, i) =>
        l.t === "gap" ? (
          <div key={i} class="px-3 py-0.5 text-[11px] text-parch-500 bg-ink-800 border-y border-line-soft">⋯ {l.n} unchanged</div>
        ) : (
          <div key={i} class={`cv flex ${l.t === "add" ? "bg-add-bg text-add-fg" : l.t === "del" ? "bg-del-bg text-del-fg" : "text-parch-300"}`}>
            <span class="w-10 shrink-0 text-right pr-1 select-none text-parch-500/60 border-r border-line-soft">{l.t !== "add" ? ++oldNo : ""}</span>
            <span class="w-10 shrink-0 text-right pr-1 select-none text-parch-500/60 border-r border-line-soft">{l.t !== "del" ? ++newNo : ""}</span>
            <span class="w-5 shrink-0 select-none text-center">{l.t === "add" ? "+" : l.t === "del" ? "−" : " "}</span>
            <span class="whitespace-pre-wrap break-all pr-3">{l.s}</span>
          </div>
        ))}
    </div>
  );
}

function HunkView({ patches }: { patches: { old: string; new: string }[] }) {
  return (
    <div class="flex-1 overflow-auto p-3 space-y-4 text-[12px] mono">
      {patches.map((p, i) => (
        <div key={i}>
          <div class="text-[11px] text-parch-500 mb-1">patch {i + 1}</div>
          {p.old && <pre class="whitespace-pre-wrap break-all rounded-l border-l-2 border-del-fg bg-del-bg text-del-fg p-2">− {p.old}</pre>}
          {p.new && <pre class="whitespace-pre-wrap break-all rounded-l border-l-2 border-add-fg bg-add-bg text-add-fg p-2 mt-0.5">+ {p.new}</pre>}
        </div>
      ))}
    </div>
  );
}

function Artifacts({ row }: { row: S.Row }) {
  const arts = S.artifacts.value;
  if (!arts) return <Skeleton lines={5} />;
  if (!arts.length) return <div class="text-parch-500">No files were created in this chat.</div>;
  const oa = S.openArtifact.value;
  const ModeBtn = ({ id, label, enabled }: { id: "diff" | "hunks" | "file"; label: string; enabled: boolean }) => (
    <button disabled={!enabled}
      onClick={() => oa && S.openArtifact.value && (S.openArtifact.value = { ...oa, mode: id })}
      class={`px-2 py-0.5 rounded text-[11px] transition-colors duration-120 ${
        oa?.mode === id ? "bg-brass text-ink-900 font-semibold"
        : enabled ? "bg-ink-600 text-parch-300 hover:text-parch-100"
        : "bg-ink-800 text-parch-500/40 cursor-not-allowed"}`}>
      {label}
    </button>
  );
  return (
    <div class="grid grid-cols-[280px_1fr] gap-4 h-full min-w-0">
      <div class="space-y-1 overflow-y-auto">
        {arts.map((a: any) => (
          <button key={a.$id} onClick={() => S.viewArtifact(row.agent, a, row)}
            class={`cv block w-full text-left px-2 py-1.5 rounded text-[12px] hover:bg-ink-700 transition-colors duration-120 ${
              S.openArtifact.value?.path === a.path ? "bg-ink-600 border-l-2 border-l-brass pl-[6px]" : ""}`}>
            <div class="mono truncate text-parch-100">{a.path?.split("/").pop()}</div>
            <div class="text-[10px] text-parch-500">{a.op} · {a.source} · {fmtNum(a.sizeBytes)} B</div>
          </button>
        ))}
      </div>
      <div class="min-w-0 border border-line rounded-lg overflow-hidden flex flex-col">
        {oa ? (
          <>
            <div class="flex items-center gap-2 px-3 py-2 border-b border-line bg-ink-800">
              <span class="text-[11px] mono text-parch-300 truncate">{oa.path}</span>
              <span class="ml-auto flex gap-1 shrink-0">
                <ModeBtn id="diff" label="Diff" enabled={!!oa.diff} />
                <ModeBtn id="hunks" label="Patches" enabled={oa.patches.length > 0} />
                <ModeBtn id="file" label="File" enabled />
              </span>
            </div>
            {oa.dataUrl ? <div class="flex-1 overflow-auto p-3"><img src={oa.dataUrl} alt={oa.path} onClick={() => (S.lightbox.value = { src: oa.dataUrl!, name: oa.path.split("/").pop() })} class="max-h-[70vh] rounded border border-line cursor-zoom-in hover:brightness-110" /></div>
              : oa.mode === "diff" && oa.diff ? <DiffView lines={oa.diff} />
              : oa.mode === "hunks" && oa.patches.length ? <HunkView patches={oa.patches} />
              : <pre class="flex-1 overflow-auto p-3 text-[12px] mono whitespace-pre-wrap break-all text-parch-100">{oa.text}</pre>}
          </>
        ) : <div class="m-auto text-parch-500 text-sm">The files this chat created will appear here.</div>}
      </div>
    </div>
  );
}

function Info({ row }: { row: S.Row }) {
  const pairs: [string, any][] = [
    ["agent", row.agent], ["sessionId", row.sessionId], ["device", row.deviceId], ["hostname", row.hostname],
    ["cwd", row.cwd], ["models", row.models], ["providers", row.providers],
    ["messages", row.messageCount], ["tool calls", row.toolCallCount], ["entries", row.entryCount],
    ["api calls", row.apiCallCount], ["duration", row.durationMin != null ? fmtDur(row.durationMin) : null],
    ["tokens in/out", `${fmtNum(row.totalInput)} / ${fmtNum(row.totalOutput)}`],
    ["cache r/w", `${fmtNum(row.cacheRead)} / ${fmtNum(row.cacheWrite)}`],
    ["cost", row.totalCost != null ? `$${Number(row.totalCost).toFixed(4)}` : "–"],
    ["size", `${fmtNum(row.sizeBytes)} B raw / ${fmtNum(row.gzSizeBytes)} B gz`],
    ["sha256", row.sha256], ["file", row.fileId], ["revision", row.revision],
    ["started", row.startedAt], ["ended", row.endedAt], ["end reason", row.endReason], ["synced", row.lastSyncAt],
  ];
  return (
    <table class="text-[12px]">
      <tbody>
        {pairs.filter(([, v]) => v != null && v !== "").map(([k, v]) => (
          <tr key={k} class="border-b border-line-soft">
            <td class="py-1 pr-4 text-parch-500 whitespace-nowrap align-top">{k}</td>
            <td class="py-1 mono break-all text-parch-300">{String(v)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ── app shell ───────────────────────────────────────────────────────────
function Rail({ mobile = false }: { mobile?: boolean }) {
  const close = () => { if (mobile) S.drawerOpen.value = false; else S.railOpen.value = false; };
  return (
    <div class={`flex-col bg-ink-800 border-r border-line ${
      mobile ? "fixed inset-y-0 left-0 z-50 w-[86vw] max-w-[360px] shadow-2xl" : "hidden md:flex w-[340px] shrink-0"}`}>
      <div class="p-3 pb-2 flex items-center gap-2">
        <span class="font-display text-lg font-semibold tracking-tight">History</span>
        <button onClick={close} title={mobile ? "Close" : "Hide list (b)"}
          class="grid place-items-center size-7 rounded border border-line text-parch-300 hover:text-brass hover:border-brass transition-colors text-[14px]"
        >◧</button>
        <ThemePicker />
        <button onClick={() => (S.sharesPanel.value = true)} class="text-[11px] text-parch-500 hover:text-brass transition-colors">shares</button>
        <button onClick={S.doLogout} class="text-[11px] text-parch-500 hover:text-parch-100 transition-colors">sign out</button>
      </div>
      <div class="px-3 pb-2 flex gap-1.5">
        {(["all", "pi", "hermes"] as const).map((a) => (
          <button key={a} onClick={() => { S.agentFilter.value = a; S.searchResults.value = null; }}
            class={`px-3 py-1.5 md:px-2 md:py-0.5 rounded-full text-[12px] md:text-[11px] border transition-colors duration-120 ${
              S.agentFilter.value === a ? "border-brass text-brass" : "border-line text-parch-300 hover:text-parch-100"}`}>
            {a === "all" ? "All" : a === "pi" ? "Pi" : "Hermes"}
          </button>
        ))}
      </div>
      <div class="px-3 pb-2">
        <input id={mobile ? "search-input-m" : "search-input"}
          class="w-full bg-ink-900 border border-line rounded px-2.5 py-2 md:py-1.5 text-[14px] md:text-[13px] outline-none focus:border-brass placeholder:text-parch-500 transition-colors"
          placeholder="Search every chat… (press /)"
          value={S.query.value}
          onInput={(e: any) => S.query.value = e.target.value}
          onKeyDown={(e: any) => { if (e.key === "Enter") S.runSearch(); if (e.key === "Escape") { S.query.value = ""; S.searchResults.value = null; e.target.blur(); } }}
        />
      </div>
      <Stats />
      <label class="flex items-center gap-1.5 px-3 pb-2 text-[11px] text-parch-500 cursor-pointer select-none">
        <input type="checkbox" checked={S.searchTools.value}
          onChange={(e: any) => { S.searchTools.value = e.target.checked; if (S.query.value.trim()) S.runSearch(); }}
          class="accent-brass" />
        include tool output in search
      </label>
      <SessionList />
    </div>
  );
}

export function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const onHash = () => setHash(location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const shareToken = parseShareRoute(hash);
  useEffect(() => { S.boot(); }, []);
  useEffect(() => { if (window.innerWidth < 768) S.drawerOpen.value = true; }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA";
      if (e.key === "/" && !typing) { e.preventDefault(); (document.getElementById("search-input") || document.getElementById("search-input-m"))?.focus(); return; }
      if (e.key === "Escape") { if (S.lightbox.value) { S.lightbox.value = null; return; } (document.activeElement as HTMLElement)?.blur?.(); return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "b" || e.key === "B") { S.railOpen.value = !S.railOpen.value; return; }
      const list = S.visible.value as any[];
      if (!list.length) return;
      const i = list.findIndex((r) => r === S.selected.value);
      if (e.key === "j" || e.key === "ArrowDown") { S.setVtDir("down"); S.openSession(list[Math.min(list.length - 1, i + 1)]); e.preventDefault(); }
      if (e.key === "k" || e.key === "ArrowUp")   { S.setVtDir("up");   S.openSession(list[Math.max(0, i - 1)]); e.preventDefault(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (shareToken) return <ShareView token={shareToken} />;
  if (S.booting.value) return <div class="h-screen grid place-items-center bg-ink-900"><Skeleton lines={6} /></div>;
  if (!S.authed.value) return <Login />;
  return (
    <div class="h-screen flex overflow-hidden">
      {S.railOpen.value && <Rail />}
      {!S.railOpen.value && (
        <button onClick={() => (S.railOpen.value = true)} title="Show list (b)"
          class="hidden md:flex fixed top-2 left-2 z-10 items-center gap-1.5 px-3 py-2 rounded-md bg-ink-700 border border-line text-parch-300 hover:text-brass hover:border-brass text-[13px] transition-colors">
          ◧ List
        </button>
      )}
      {S.drawerOpen.value && (
        <>
          <div class="fixed inset-0 bg-black/60 z-40 md:hidden" onClick={() => (S.drawerOpen.value = false)} />
          <Rail mobile />
        </>
      )}
      <Detail />
      {S.sharesPanel.value && <SharesPanel onClose={() => (S.sharesPanel.value = false)} />}
      <Lightbox />
      {S.error.value && (
        <div class="fixed bottom-4 right-4 bg-del-bg border border-del-fg/40 text-del-fg text-sm rounded px-4 py-2 cursor-pointer"
          onClick={() => (S.error.value = "")}>
          {S.error.value} ✕
        </div>
      )}
    </div>
  );
}
