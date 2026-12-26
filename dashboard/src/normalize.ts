export type TItem = {
  kind: "user" | "assistant" | "tool" | "system";
  text: string;
  tools: { name: string; args: string; color?: number }[];
  images?: { data: string; mime: string }[];
  parts?: Array<{ kind: "text" | "preview"; s: string }>;
  refs?: string[];
  color?: number;
  ts?: string;
  entryId?: string;
  model?: string;
};

const clip = (s: string, n = 2000) => (s.length > n ? s.slice(0, n) + "…" : s);

// pasted-media reference tokens we replace with real rendered media
const STRIP_RE = /(?:MEDIA:|@image:|@file:)([^\n]*?\.(?:png|jpe?g|gif|webp|svg|bmp|m4a|mp3|wav|ogg|opus|flac|mp4|webm|mov|pdf|md|txt|json|html|oui)|\/[^\s]+)/gi;
const stripMediaRefs = (s: string) => s.replace(STRIP_RE, "").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
// chat-app widget directives (::preview{...} etc.) — meaningless outside the live chat
const DIRECTIVE_RE = /^::[\w-]+\{[^}\n]*\}[ \t]*$/gm;
const stripAll = (s: string) => stripMediaRefs(s.replace(DIRECTIVE_RE, "")).replace(/\n{3,}/g, "\n\n").trim();
// split a message at ::preview{file=...} lines so widgets render inline, in place
const PREVIEW_LINE = /^::[\w-]+\{[^}\n]*?file="([^"]+)"[^}\n]*\}[ \t]*$/;
function splitPreviews(raw: string): { parts?: Array<{ kind: "text" | "preview"; s: string }> } {
  if (!raw.includes("::")) return {};
  const parts: Array<{ kind: "text" | "preview"; s: string }> = [];
  let buf: string[] = [];
  let found = false;
  for (const ln of raw.split("\n")) {
    const m = PREVIEW_LINE.exec(ln.trim());
    if (m) {
      found = true;
      const t = stripAll(buf.join("\n"));
      if (t) parts.push({ kind: "text", s: t });
      parts.push({ kind: "preview", s: m[1] });
      buf = [];
    } else buf.push(ln);
  }
  if (!found) return {};
  const t = stripAll(buf.join("\n"));
  if (t) parts.push({ kind: "text", s: t });
  return { parts };
}

// basenames of media refs in a message — used for "not archived" fallback chips
const MEDIA_NAME_RE = /(?:MEDIA:|@image:|@file:)([^\n]*?\.(?:png|jpe?g|gif|webp|svg|bmp|m4a|mp3|wav|ogg|opus|flac|mp4|webm|mov|pdf)|\/[^\s]+)/gi;
const extractRefs = (s: string) => [...s.matchAll(MEDIA_NAME_RE)].map((m) => (m[1] || "").trim().split("/").pop() || "").filter(Boolean);

/** Hermes export format: {type:'session'} header + {type:'message', role, content, toolCalls:[{function}]} */
export function normalizeHermes(entries: any[]): TItem[] {
  const out: TItem[] = [];
  for (const e of entries) {
    if (e.type !== "message") continue;
    const tools = (e.toolCalls || []).map((c: any) => ({
      name: c?.function?.name || "?",
      args: String(c?.function?.arguments || ""),
    }));
    let text = e.content || "";
    if (e.role === "tool") text = `[${e.toolName || "?"}] ${text}`;
    else text = stripAll(text);
    const { parts } = e.role === "tool" ? {} : splitPreviews(e.content || "");
    const refs = e.role === "tool" ? [] : [...new Set(extractRefs(e.content || ""))];
    out.push({ kind: e.role === "tool" ? "tool" : e.role === "user" ? "user" : "assistant",
               text, tools, parts, refs: refs.length ? refs : undefined, ts: e.timestamp, entryId: String(e.id ?? ""), });
  }
  return out;
}

/** Pi native format: {type:'message', message:{role, content:[blocks]}} + model_change etc. */
export function normalizePi(entries: any[]): TItem[] {
  const out: TItem[] = [];
  for (const e of entries) {
    if (e.type === "model_change") {
      out.push({ kind: "system", text: `model → ${e.provider || ""}/${e.modelId || "?"}`, tools: [], ts: e.timestamp, entryId: String(e.id ?? "") });
      continue;
    }
    if (e.type !== "message" || !e.message) continue;
    const m = e.message;
    let text = "";
    const tools: { name: string; args: string }[] = [];
    const images: { data: string; mime: string }[] = [];
    const blocks = Array.isArray(m.content) ? m.content : [];
    for (const b of blocks) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text" && b.text) text += (text ? "\n" : "") + b.text;
      else if (b.type === "thinking") { /* keep transcripts readable: skip raw thinking */ }
      else if (b.type === "toolCall") tools.push({ name: b.name || "?", args: JSON.stringify(b.arguments ?? {}) });
      else if (b.type === "image" && b.data) images.push({ data: String(b.data), mime: String(b.mimeType || "image/png") });
      else if (b.type === "toolResult" && b.content) text += (text ? "\n" : "") + String(b.content);
    }
    if (typeof m.content === "string") text = m.content;
    const role = m.role === "toolResult" ? "tool" : m.role === "user" ? "user" : "assistant";
    if (role === "tool") text = `[${m.toolName || "?"}] ${text}`;
    const { parts } = role === "tool" ? {} : splitPreviews(text);
    const refs = role === "tool" ? [] : [...new Set(extractRefs(text))];
    if (role !== "tool") text = stripAll(text);
    out.push({ kind: role, text, tools, parts, refs: refs.length ? refs : undefined, images: images.length ? images : undefined, ts: e.timestamp, entryId: String(e.id ?? ""), model: m.model });
  }
  return out;
}
