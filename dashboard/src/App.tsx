import { h, Fragment } from "preact";
import { useEffect, useState } from "preact/hooks";
import * as S from "./store";
import { sessionTitle } from "./store";
import type { TItem } from "./normalize";
import type { Agent } from "./config";

const Badge = ({ agent }: { agent: Agent }) => (
  <span class={`text-[10px] font-bold px-1.5 py-0.5 rounded ${agent === "pi" ? "bg-orange-500/20 text-orange-400" : "bg-violet-500/20 text-violet-400"}`}>
    {agent === "pi" ? "PI" : "HERMES"}
  </span>
);

const fmtDate = (iso?: string) => (iso || "").slice(0, 16).replace("T", " ");
const fmtNum = (n?: number) => (n == null ? "–" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));

function Login() {
  const [email, setEmail] = useState("history@dashboard.local");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (e: Event) => {
    e.preventDefault(); setBusy(true); setErr("");
    try { await S.doLogin(email, pw); } catch (x: any) { setErr(x?.message || String(x)); }
    setBusy(false);
  };
  return (
    <div class="h-screen grid place-items-center">
      <form onSubmit={go} class="w-80 space-y-3 bg-[#11151f] border border-[#232a38] rounded-xl p-6">
        <div class="text-lg font-semibold">History</div>
        <div class="text-xs text-slate-500 -mt-2">Cross-agent session archive</div>
        <input class="w-full bg-[#0b0e14] border border-[#2a3140] rounded px-3 py-2 outline-none focus:border-sky-600"
          type="email" value={email} onInput={(e: any) => setEmail(e.target.value)} placeholder="email" />
        <input class="w-full bg-[#0b0e14] border border-[#2a3140] rounded px-3 py-2 outline-none focus:border-sky-600"
          type="password" value={pw} onInput={(e: any) => setPw(e.target.value)} placeholder="password" autoFocus />
        {err && <div class="text-red-400 text-xs">{err}</div>}
        <button disabled={busy} class="w-full bg-sky-600 hover:bg-sky-500 disabled:opacity-50 rounded py-2 font-medium">
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}

function Stats() {
  const ss = S.sessions.value;
  const total = ss.length;
  const msgs = ss.reduce((a, s) => a + (s.messageCount || 0), 0);
  const cost = ss.reduce((a, s) => a + (Number(s.totalCost) || 0), 0);
  const tok = ss.reduce((a, s) => a + (s.totalInput || 0) + (s.totalOutput || 0), 0);
  return (
    <div class="grid grid-cols-4 gap-1 text-center text-[11px] px-3 py-2 border-b border-[#1b2130] bg-[#0e1219]">
      <div><div class="font-semibold text-slate-200">{total}</div><div class="text-slate-500">chats</div></div>
      <div><div class="font-semibold text-slate-200">{fmtNum(msgs)}</div><div class="text-slate-500">msgs</div></div>
      <div><div class="font-semibold text-slate-200">{fmtNum(tok)}</div><div class="text-slate-500">tokens</div></div>
      <div><div class="font-semibold text-slate-200">${cost.toFixed(2)}</div><div class="text-slate-500">cost</div></div>
    </div>
  );
}

function SessionList() {
  if (S.searching.value) return <div class="p-4 text-slate-500 text-sm">searching…</div>;
  const results = S.searchResults.value;
  const list = results ?? S.visible.value;
  return (
    <div class="flex-1 overflow-y-auto">
      {list.map((r: any) =>
        results ? (
          <button key={r.$id} onClick={() => {
            const row = S.sessions.value.find((x) => x.sessionId === r.sessionId);
            if (row) S.openSession(row, r.entryId);
          }}
            class="cv block w-full text-left px-3 py-2 border-b border-[#161c28] hover:bg-[#131926]">
            <div class="text-[11px] text-sky-400/80 mono truncate">{(r.text || "").slice(0, 90)}</div>
            <div class="text-[10px] text-slate-500 mt-0.5">{fmtDate(r.timestamp)} · {r.role || r.type}</div>
          </button>
        ) : (
          <button key={r.agent + r.sessionId} onClick={() => S.openSession(r)}
            class={`cv block w-full text-left px-3 py-2 border-b border-[#161c28] hover:bg-[#131926] ${S.selected.value === r ? "bg-[#18202f]" : ""}`}>
            <div class="flex items-center gap-2">
              <Badge agent={r.agent} />
              <span class="truncate font-medium text-[13px]">{sessionTitle(r)}</span>
            </div>
            <div class="text-[11px] text-slate-500 mt-0.5">
              {fmtDate(r.startedAt)} · {r.messageCount ?? "–"} msgs · {r.toolCallCount ?? "–"} tools
              {(r.endReason && r.endReason !== "null") ? ` · ${r.endReason}` : ""}
            </div>
          </button>
        ))}
      {!list.length && <div class="p-4 text-slate-500 text-sm">no sessions</div>}
    </div>
  );
}

function Item({ it }: { it: TItem }) {
  const styles: Record<string, string> = {
    user: "border-l-2 border-sky-500 bg-[#101725]",
    assistant: "border-l-2 border-emerald-600/60 bg-[#0f151d]",
    tool: "border-l-2 border-slate-700 bg-[#0d1119]",
    system: "border-l-2 border-amber-600/50 bg-[#12100d]",
  };
  return (
    <div id={`e-${it.entryId}`} class={`cv rounded-r px-3 py-2 mb-2 ${styles[it.kind]}`}>
      <div class="flex items-center gap-2 text-[10px] uppercase tracking-wide text-slate-500 mb-1">
        <span>{it.kind}</span>
        {it.ts && <span class="mono normal-case">{fmtDate(it.ts)}</span>}
        {it.model && <span class="mono normal-case truncate">{it.model}</span>}
      </div>
      {it.text && <div class="pre-wrap text-[13px] max-h-[400px] overflow-y-auto">{it.text}</div>}
      {it.tools.map((t) => (
        <details class="mt-1 group">
          <summary class="cursor-pointer text-[12px] mono text-fuchsia-300/80 hover:text-fuchsia-200 select-none">
            ⚙ {t.name} <span class="text-slate-500">{t.args.slice(0, 70)}</span>
          </summary>
          <pre class="mt-1 p-2 bg-black/40 rounded text-[11px] mono overflow-x-auto max-h-72 whitespace-pre-wrap break-all">{t.args}</pre>
        </details>
      ))}
    </div>
  );
}

function Detail() {
  const row = S.selected.value;
  if (!row) return <div class="flex-1 grid place-items-center text-slate-600">pick a session ←</div>;
  const Tab = ({ id, label }: { id: "transcript" | "artifacts" | "info"; label: string }) => (
    <button onClick={() => (S.tab.value = id)}
      class={`px-3 py-1.5 text-sm border-b-2 ${S.tab.value === id ? "border-sky-500 text-slate-100" : "border-transparent text-slate-500 hover:text-slate-300"}`}>
      {label}{id === "artifacts" && S.artifacts.value ? ` (${S.artifacts.value.length})` : ""}
    </button>
  );
  return (
    <div class="flex-1 flex flex-col min-w-0">
      <div class="px-4 pt-3 border-b border-[#1b2130]">
        <div class="flex items-center gap-2">
          <Badge agent={row.agent} />
          <span class="font-semibold truncate">{sessionTitle(row)}</span>
          <span class="ml-auto flex gap-1">
            <button onClick={() => S.exportSession(row, "gz")} class="text-[11px] px-2 py-1 rounded bg-[#1a2233] hover:bg-[#22304a]">↓ .jsonl.gz</button>
            <button onClick={() => S.exportSession(row, "json")} class="text-[11px] px-2 py-1 rounded bg-[#1a2233] hover:bg-[#22304a]">↓ .json</button>
          </span>
        </div>
        <div class="text-[11px] text-slate-500 mt-1 mono truncate">
          {row.cwd || row.slug || ""} · {fmtDate(row.startedAt)}{row.endedAt ? ` → ${fmtDate(row.endedAt)}` : ""}
          {row.endReason ? ` · ${row.endReason}` : ""} · rev {row.revision ?? "–"} · {fmtNum(row.gzSizeBytes)} gz
        </div>
        <div class="flex gap-1 mt-2">
          <Tab id="transcript" label="Transcript" />
          <Tab id="artifacts" label="Artifacts" />
          <Tab id="info" label="Info" />
        </div>
      </div>
      <div class="flex-1 overflow-y-auto p-4 min-w-0">
        {S.loadingDetail.value && <div class="text-slate-500">loading transcript…</div>}
        {!S.loadingDetail.value && S.tab.value === "transcript" && (S.transcript.value || []).map((it, i) => <Item key={i} it={it} />)}
        {!S.loadingDetail.value && S.tab.value === "artifacts" && <Artifacts row={row} />}
        {!S.loadingDetail.value && S.tab.value === "info" && <Info row={row} />}
      </div>
    </div>
  );
}

function DiffView({ lines }: { lines: NonNullable<S.OpenArt["diff"]> }) {
  let oldNo = 0, newNo = 0;
  return (
    <div class="flex-1 overflow-auto text-[12px] mono">
      {lines.map((l, i) =>
        l.t === "gap" ? (
          <div key={i} class="px-3 py-0.5 text-[11px] text-slate-600 bg-[#0c1017] border-y border-[#161c28]">⋯ {l.n} unchanged</div>
        ) : (
          <div key={i} class={`cv flex ${l.t === "add" ? "bg-emerald-950/60 text-emerald-200" : l.t === "del" ? "bg-red-950/60 text-red-300" : "text-slate-400"}`}>
            <span class="w-10 shrink-0 text-right pr-1 select-none text-slate-600 border-r border-[#1a2130]">{l.t !== "add" ? ++oldNo : ""}</span>
            <span class="w-10 shrink-0 text-right pr-1 select-none text-slate-600 border-r border-[#1a2130]">{l.t !== "del" ? ++newNo : ""}</span>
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
          <div class="text-[11px] text-slate-500 mb-1">patch {i + 1}</div>
          {p.old && <pre class="whitespace-pre-wrap break-all rounded-l border-l-2 border-red-700 bg-red-950/50 text-red-300 p-2">− {p.old}</pre>}
          {p.new && <pre class="whitespace-pre-wrap break-all rounded-l border-l-2 border-emerald-600 bg-emerald-950/50 text-emerald-200 p-2 mt-0.5">+ {p.new}</pre>}
        </div>
      ))}
    </div>
  );
}

function Artifacts({ row }: { row: S.Row }) {
  const arts = S.artifacts.value;
  if (!arts) return <div class="text-slate-500">loading…</div>;
  if (!arts.length) return <div class="text-slate-500">no artifacts recorded for this session</div>;
  const oa = S.openArtifact.value;
  const ModeBtn = ({ id, label, enabled }: { id: "diff" | "hunks" | "file"; label: string; enabled: boolean }) => (
    <button disabled={!enabled}
      onClick={() => oa && S.openArtifact.value && (S.openArtifact.value = { ...oa, mode: id })}
      class={`px-2 py-0.5 rounded text-[11px] ${oa?.mode === id ? "bg-sky-600 text-white" : enabled ? "bg-[#1a2233] text-slate-300 hover:bg-[#22304a]" : "bg-[#11151d] text-slate-700 cursor-not-allowed"}`}>
      {label}
    </button>
  );
  return (
    <div class="grid grid-cols-[280px_1fr] gap-4 h-full min-w-0">
      <div class="space-y-1 overflow-y-auto">
        {arts.map((a: any) => (
          <button key={a.$id} onClick={() => S.viewArtifact(row.agent, a, row)}
            class={`cv block w-full text-left px-2 py-1.5 rounded text-[12px] hover:bg-[#151c2a] ${S.openArtifact.value?.path === a.path ? "bg-[#18202f]" : ""}`}>
            <div class="mono truncate">{a.path?.split("/").pop()}</div>
            <div class="text-[10px] text-slate-500">{a.op} · {a.source} · {fmtNum(a.sizeBytes)} B</div>
          </button>
        ))}
      </div>
      <div class="min-w-0 border border-[#1b2130] rounded-lg overflow-hidden flex flex-col">
        {oa ? (
          <>
            <div class="flex items-center gap-2 px-3 py-2 border-b border-[#1b2130] bg-[#0e1219]">
              <span class="text-[11px] mono text-slate-400 truncate">{oa.path}</span>
              <span class="ml-auto flex gap-1 shrink-0">
                <ModeBtn id="diff" label="Diff" enabled={!!oa.diff} />
                <ModeBtn id="hunks" label="Patches" enabled={oa.patches.length > 0} />
                <ModeBtn id="file" label="File" enabled />
              </span>
            </div>
            {oa.mode === "diff" && oa.diff ? <DiffView lines={oa.diff} />
              : oa.mode === "hunks" && oa.patches.length ? <HunkView patches={oa.patches} />
              : <pre class="flex-1 overflow-auto p-3 text-[12px] mono whitespace-pre-wrap break-all">{oa.text}</pre>}
          </>
        ) : <div class="m-auto text-slate-600 text-sm">select a file</div>}
      </div>
    </div>
  );
}

function Info({ row }: { row: S.Row }) {
  const pairs: [string, any][] = [
    ["agent", row.agent], ["sessionId", row.sessionId], ["device", row.deviceId], ["hostname", row.hostname],
    ["cwd", row.cwd], ["models", row.models], ["providers", row.providers],
    ["messages", row.messageCount], ["tool calls", row.toolCallCount], ["entries", row.entryCount],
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
          <tr key={k} class="border-b border-[#141a26]">
            <td class="py-1 pr-4 text-slate-500 whitespace-nowrap align-top">{k}</td>
            <td class="py-1 mono break-all">{String(v)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function App() {
  useEffect(() => { S.boot(); }, []);
  if (S.booting.value) return <div class="h-screen grid place-items-center text-slate-500">loading…</div>;
  if (!S.authed.value) return <Login />;
  return (
    <div class="h-screen flex overflow-hidden">
      <div class="w-[340px] shrink-0 border-r border-[#1b2130] flex flex-col bg-[#0d1119]">
        <div class="p-3 pb-2 flex items-center gap-2">
          <span class="font-bold tracking-tight">History</span>
          <button onClick={S.doLogout} class="ml-auto text-[11px] text-slate-500 hover:text-slate-300">sign out</button>
        </div>
        <div class="px-3 pb-2 flex gap-1">
          {(["all", "pi", "hermes"] as const).map((a) => (
            <button onClick={() => { S.agentFilter.value = a; S.searchResults.value = null; }}
              class={`px-2 py-0.5 rounded-full text-[11px] border ${S.agentFilter.value === a ? "border-sky-500 text-sky-300 bg-sky-500/10" : "border-[#2a3140] text-slate-400"}`}>
              {a === "all" ? "All" : a === "pi" ? "Pi" : "Hermes"}
            </button>
          ))}
        </div>
        <div class="px-3 pb-2">
          <input
            class="w-full bg-[#0b0e14] border border-[#2a3140] rounded px-2.5 py-1.5 text-[13px] outline-none focus:border-sky-600"
            placeholder="full-text search… (Enter)"
            value={S.query.value}
            onInput={(e: any) => S.query.value = e.target.value}
            onKeyDown={(e: any) => { if (e.key === "Enter") S.runSearch(); if (e.key === "Escape") { S.query.value = ""; S.searchResults.value = null; } }}
          />
        </div>
        <Stats />
        <SessionList />
      </div>
      <Detail />
      {S.error.value && (
        <div class="fixed bottom-4 right-4 bg-red-900/80 border border-red-700 text-red-100 text-sm rounded px-4 py-2"
          onClick={() => (S.error.value = "")}>
          {S.error.value} ✕
        </div>
      )}
    </div>
  );
}
