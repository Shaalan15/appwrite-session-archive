export type TItem = {
  kind: "user" | "assistant" | "tool" | "system";
  text: string;
  tools: { name: string; args: string }[];
  ts?: string;
  entryId?: string;
  model?: string;
};

const clip = (s: string, n = 2000) => (s.length > n ? s.slice(0, n) + "…" : s);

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
    out.push({ kind: e.role === "tool" ? "tool" : e.role === "user" ? "user" : "assistant",
               text, tools, ts: e.timestamp, entryId: String(e.id ?? ""), });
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
    const blocks = Array.isArray(m.content) ? m.content : [];
    for (const b of blocks) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text" && b.text) text += (text ? "\n" : "") + b.text;
      else if (b.type === "thinking") { /* keep transcripts readable: skip raw thinking */ }
      else if (b.type === "toolCall") tools.push({ name: b.name || "?", args: JSON.stringify(b.arguments ?? {}) });
      else if (b.type === "image") text += (text ? "\n" : "") + "[image]";
      else if (b.type === "toolResult" && b.content) text += (text ? "\n" : "") + String(b.content);
    }
    if (typeof m.content === "string") text = m.content;
    const role = m.role === "toolResult" ? "tool" : m.role === "user" ? "user" : "assistant";
    if (role === "tool") text = `[${m.toolName || "?"}] ${text}`;
    out.push({ kind: role, text, tools, ts: e.timestamp, entryId: String(e.id ?? ""), model: m.model });
  }
  return out;
}
