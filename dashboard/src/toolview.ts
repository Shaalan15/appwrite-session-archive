const short = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);
const base = (p: unknown) => (typeof p === "string" ? p.split("/").filter(Boolean).pop() || p : "file");

/** Friendly one-line label for a tool call, per known tool vocabulary (Hermes + Pi). */
export function toolLabel(name: string, argsRaw: string): string {
  let a: any = {};
  try { a = JSON.parse(argsRaw); } catch {}
  switch (name) {
    case "terminal": case "bash":
      return `Ran ${short(String(a.command || a.cmd || "").split("\n")[0], 64)}`;
    case "execute_code": {
      const line = String(a.code || "").split("\n").find((l: string) => l.trim() && !l.trim().startsWith("#") && !l.trim().startsWith("import")) || "";
      return `Ran code ${short(line.trim(), 52)}`;
    }
    case "read_file": case "read": return `Read ${base(a.path)}`;
    case "write_file": case "write": return `Wrote ${base(a.path)}`;
    case "patch": case "edit": return `Edited ${base(a.path)}`;
    case "search_files": return `Searched ${short(String(a.pattern || ""), 40)}`;
    case "web_search": return `Web search ${short(String(a.query || ""), 48)}`;
    case "web_extract": return `Fetched ${short(String(a.urls?.[0] || "").replace(/^https?:\/\//, ""), 44)}`;
    case "browser_exec": {
      const cm = String(a.code || "").match(/#\s*(.+)/);
      return cm ? `Browser: ${short(cm[1], 52)}` : "Browser action";
    }
    case "vision_analyze": return "Analyzed image";
    case "memory": return "Updated memory";
    case "skill_view": return `Loaded skill ${a.name || ""}`;
    case "skill_manage": return `Managed skill ${a.operations?.[0]?.name || ""}`;
    case "delegate_task": return `Delegated ${short(String(a.tasks?.[0]?.goal || ""), 48)}`;
    case "process_manage": return `Process: ${a.action || "?"}`;
    default: return name;
  }
}

/** Extract the meaningful payload from a tool result (often "[name] {json}"). */
export function humanizeResult(text: string): { label: string; body: string } {
  const m = text.match(/^\[([^\]]+)\]\s*/);
  const rest = m ? text.slice(m[0].length) : text;
  try {
    const j = JSON.parse(rest);
    if (j && typeof j === "object" && !Array.isArray(j)) {
      const body = j.output ?? j.content ?? j.stdout ?? j.text
        ?? (Array.isArray(j.results) || Array.isArray(j.matches) ? JSON.stringify(j.results ?? j.matches, null, 1) : null);
      if (typeof body === "string" && body.trim()) return { label: "output", body };
      if (body != null) return { label: "output", body: JSON.stringify(body, null, 1) };
      if (j.error || j.message) return { label: "error", body: String(j.error || j.message) };
    }
  } catch { /* not JSON — show as-is */ }
  return { label: "result", body: rest };
}

/** Best readable expansion body for a tool call's arguments. */
export function prettyArgs(name: string, argsRaw: string): string {
  let a: any = null;
  try { a = JSON.parse(argsRaw); } catch {}
  if (a && typeof a === "object") {
    if (typeof a.code === "string") return a.code;
    if (typeof a.command === "string") return a.command;
    if (typeof a.cmd === "string") return a.cmd;
    return JSON.stringify(a, null, 1);
  }
  return argsRaw;
}

/** Hues used to color-link a tool call to its output. */
export const PALETTE = [210, 28, 268, 152, 338, 48, 186, 4];
export const hue = (i?: number) => `hsl(${PALETTE[(i ?? 0) % PALETTE.length]} 60% 58%)`;
export const hueSoft = (i?: number) => `hsl(${PALETTE[(i ?? 0) % PALETTE.length]} 45% 16%)`;

/**
 * Pair each tool call with its result: calls get sequential color ids; a result
 * takes the color of the oldest unmatched call with the same tool name.
 */
export function pairTools(items: { kind: string; text: string; tools: { name: string; color?: number }[]; color?: number }[]) {
  const pending: Record<string, number[]> = {};
  let n = 0;
  for (const it of items) {
    for (const t of it.tools) {
      t.color = n;
      (pending[t.name] ||= []).push(n);
      n++;
    }
    if (it.kind === "tool") {
      const m = it.text.match(/^\[([^\]]+)\]/);
      const q = m ? pending[m[1]] : undefined;
      it.color = q && q.length ? q.shift()! : n % PALETTE.length;
    }
  }
}
