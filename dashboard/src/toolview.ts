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
