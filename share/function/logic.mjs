/** Pure gate: what the resolver may serve for a given share row, evaluated server-side. */
export function decide(row, nowIso) {
  if (!row) return "notfound";
  if (row.expiresAt && new Date(row.expiresAt) <= new Date(nowIso)) return "expired";
  return "ok";
}
