import type { TItem } from "./normalize";

export type ArtOp =
  | { kind: "write"; content: string }
  | { kind: "patch"; old: string; new: string };

/** Resolve a tool-call path against the session cwd (mirrors sync-side logic). */
function resolvePath(p: string, cwd: string): string {
  if (p.startsWith("/") || p.startsWith("~/")) return p;
  return (cwd || "") + "/" + p;
}

function pathMatches(resolved: string, artifactPath: string): boolean {
  if (resolved === artifactPath) return true;
  if (resolved.startsWith("~/")) return artifactPath.endsWith("/" + resolved.slice(2));
  return false;
}

function parseArgs(raw: unknown): any {
  if (typeof raw === "string") { try { return JSON.parse(raw); } catch { return null; } }
  return raw && typeof raw === "object" ? raw : null;
}

/** All write/patch ops a session performed on `path`, in transcript order. */
export function collectOps(items: TItem[], path: string, cwd: string): ArtOp[] {
  const ops: ArtOp[] = [];
  for (const it of items) {
    for (const t of it.tools) {
      const a = parseArgs(t.args);
      if (!a || typeof a.path !== "string") continue;
      if (!pathMatches(resolvePath(a.path, cwd), path)) continue;
      if (t.name === "write_file" && typeof a.content === "string") {
        ops.push({ kind: "write", content: a.content });
      } else if (t.name === "patch") {
        // Hermes shape: old_string/new_string. Pi shape: edits[]
        if (typeof a.old_string === "string") ops.push({ kind: "patch", old: a.old_string, new: a.new_string ?? "" });
        for (const ed of Array.isArray(a.edits) ? a.edits : []) {
          if (typeof ed?.oldText === "string") ops.push({ kind: "patch", old: ed.oldText, new: ed.newText ?? "" });
        }
      }
    }
  }
  return ops;
}

export type DiffLine = { t: "eq" | "add" | "del"; s: string };

/** Line diff: common prefix/suffix trim, then LCS on the middle (capped). */
export function diffLines(aIn: string[], bIn: string[]): DiffLine[] | null {
  let a = aIn, b = bIn, head = 0, tailA = a.length, tailB = b.length;
  while (head < tailA && head < tailB && a[head] === b[head]) head++;
  while (tailA > head && tailB > head && a[tailA - 1] === b[tailB - 1]) { tailA--; tailB--; }
  const midA = a.slice(head, tailA), midB = b.slice(head, tailB);
  if (midA.length * midB.length > 4_000_000) return null; // too big to diff cheaply
  const out: DiffLine[] = [];
  for (let i = 0; i < head; i++) out.push({ t: "eq", s: a[i] });
  // classic LCS DP on the trimmed middle
  const n = midA.length, m = midB.length;
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) { out.push({ t: "eq", s: midA[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: "del", s: midA[i] }); i++; }
    else { out.push({ t: "add", s: midB[j] }); j++; }
  }
  while (i < n) out.push({ t: "del", s: midA[i++] });
  while (j < m) out.push({ t: "add", s: midB[j++] });
  for (let k = tailA; k < aIn.length; k++) out.push({ t: "eq", s: aIn[k] });
  return out;
}

/** Collapse long eq runs: keep context of 3 lines around changes. */
export function collapse(diff: DiffLine[], ctx = 3): (DiffLine | { t: "gap"; n: number })[] {
  const keep = new Set<number>();
  diff.forEach((d, idx) => {
    if (d.t !== "eq") for (let k = idx - ctx; k <= idx + ctx; k++) if (k >= 0 && k < diff.length) keep.add(k);
  });
  const out: (DiffLine | { t: "gap"; n: number })[] = [];
  let gap = 0;
  diff.forEach((d, idx) => {
    if (keep.has(idx)) { if (gap) { out.push({ t: "gap", n: gap }); gap = 0; } out.push(d); }
    else gap++;
  });
  if (gap) out.push({ t: "gap", n: gap });
  return out;
}
