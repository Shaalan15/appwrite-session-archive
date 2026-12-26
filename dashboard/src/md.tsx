import { h } from "preact";
import { useState } from "preact/hooks";
import type { VNode } from "preact";

/**
 * Minimal markdown renderer for transcript text — headings, lists, tables,
 * blockquotes, hr, fenced code with copy, inline code/bold/italic/links.
 * Builds vnodes only (no innerHTML), so it is XSS-safe by construction.
 */

const CODE_CLS = "px-1 py-px rounded bg-ink-800 border border-line-soft text-[12px] mono";

function inline(text: string): (string | VNode)[] {
  const parts: (string | VNode)[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\n]+\))/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const t = m[0];
    if (t[0] === "`")
      parts.push(<code key={k++} class={CODE_CLS} style={{ color: "var(--brass)" }}>{t.slice(1, -1)}</code>);
    else if (t.startsWith("**") || t.startsWith("__"))
      parts.push(<strong key={k++} class="font-semibold text-parch-50">{inline(t.slice(2, -2))}</strong>);
    else if (t[0] === "*")
      parts.push(<em key={k++}>{inline(t.slice(1, -1))}</em>);
    else {
      const mm = /\[([^\]]+)\]\(([^)\s]+)[^)]*\)/.exec(t)!;
      const href = mm[2];
      if (/^https?:/.test(href))
        parts.push(<a key={k++} href={href} target="_blank" rel="noreferrer" class="text-brass underline decoration-line hover:decoration-brass">{mm[1]}</a>);
      else parts.push(t);
    }
    last = m.index + t.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [ok, setOk] = useState(false);
  const copy = () =>
    navigator.clipboard?.writeText(code).then(() => { setOk(true); setTimeout(() => setOk(false), 1200); }).catch(() => {});
  return (
    <div class="my-2 rounded border border-line-soft bg-ink-800 overflow-hidden">
      <div class="flex items-center justify-between px-2.5 py-1 border-b border-line-soft bg-ink-700/50">
        <span class="text-[10px] uppercase tracking-wider text-parch-500">{lang || "code"}</span>
        <button onClick={copy} class="text-[10.5px] text-parch-500 hover:text-brass transition-colors select-none">
          {ok ? "✓ copied" : "copy"}
        </button>
      </div>
      <pre class="p-2.5 text-[12px] mono leading-relaxed overflow-x-auto whitespace-pre text-parch-100">{code}</pre>
    </div>
  );
}

type ListItem = { marker: string; depth: number; text: string };

const isList = (l: string) => /^(\s*)([-*+] |\d+[.)] )/.test(l);
const isBlockStart = (l: string) =>
  /^(#{1,4} |```|>)/.test(l) || isList(l) || /^\|.*\|\s*$/.test(l.trim()) || /^\s*(-{3,}|\*{3,})\s*$/.test(l);

export function Md({ text }: { text: string }) {
  const out: VNode[] = [];
  const lines = text.split("\n");
  let i = 0, k = 0;
  while (i < lines.length) {
    const ln = lines[i];
    const fence = /^\s*```(\w*)/.exec(ln);
    if (fence) {
      const buf: string[] = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push(<CodeBlock key={k++} lang={fence[1]} code={buf.join("\n")} />);
      continue;
    }
    const h = /^(#{1,4}) (.+)/.exec(ln);
    if (h) {
      const size = ["", "text-[19px]", "text-[16.5px]", "text-[14.5px]", "text-[13.5px]"][h[1].length];
      out.push(<div key={k++} class={`font-display font-semibold text-parch-50 mt-3 mb-1 ${size}`}>{inline(h[2])}</div>);
      i++; continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(ln)) { out.push(<hr key={k++} class="my-3 border-line" />); i++; continue; }
    if (/^>\s?/.test(ln)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, "")); i++; }
      out.push(<div key={k++} class="border-l-2 border-parch-500 pl-3 my-2 text-parch-300 italic space-y-1">
        {buf.map((b, j) => <div key={j}>{inline(b)}</div>)}</div>);
      continue;
    }
    if (/^\|.*\|\s*$/.test(ln.trim()) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1].trim())) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i].trim())) {
        const t = lines[i].trim();
        if (!/^\|[\s:|-]+\|$/.test(t)) rows.push(t.slice(1, -1).split("|").map((c) => c.trim()));
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        <div key={k++} class="my-2 overflow-x-auto">
          <table class="text-[12.5px] border border-line rounded">
            <thead><tr>{head.map((c, j) => <th key={j} class="px-2 py-1 bg-ink-700 border-b border-line text-left font-semibold whitespace-nowrap">{inline(c)}</th>)}</tr></thead>
            <tbody>{body.map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci} class="px-2 py-1 border-b border-line-soft align-top">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>);
      continue;
    }
    if (isList(ln)) {
      const items: ListItem[] = [];
      while (i < lines.length && isList(lines[i])) {
        const u = /^(\s*)[-*+] (.+)/.exec(lines[i]);
        const o = /^(\s*)(\d+)[.)] (.+)/.exec(lines[i]);
        if (!u && !o) break;
        const indent = (u || o)![1];
        items.push({ marker: u ? "•" : `${o![2]}.`, depth: Math.min(3, Math.floor(indent.length / 2)), text: u ? u[2] : o![3] });
        i++;
      }
      out.push(<div key={k++} class="my-1.5 space-y-1">
        {items.map((it2, j) => (
          <div key={j} class="flex gap-2" style={{ marginLeft: `${it2.depth * 1.15}rem` }}>
            <span class="text-parch-500 shrink-0 select-none tabular-nums">{it2.marker}</span>
            <span class="min-w-0 flex-1">{inline(it2.text)}</span>
          </div>))}
      </div>);
      continue;
    }
    if (!ln.trim()) { i++; continue; }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { buf.push(lines[i]); i++; }
    if (!buf.length) { buf.push(lines[i]); i++; }
    out.push(<p key={k++} class="my-1.5">{inline(buf.join("\n"))}</p>);
  }
  return <div class="text-[14.5px] md:text-[13.5px] leading-relaxed min-w-0">{out}</div>;
}
