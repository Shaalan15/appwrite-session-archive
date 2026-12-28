/** Share-link pure logic: capability tokens, route parsing, expiry math. No I/O here. */

export const TOKEN_RE = /^[a-z0-9]{32}$/;

/** 32 lowercase hex chars (128 bits) from the CSPRNG — this is the whole secret. */
export function newToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `#/s/<token>` → token, else null. */
export function parseShareRoute(hash: string): string | null {
  const m = /^#\/s\/([a-z0-9]{32})$/.exec(hash || "");
  return m ? m[1] : null;
}

export const EXPIRY_OPTIONS = [
  { label: "1 hour", ms: 3_600_000 },
  { label: "1 day", ms: 86_400_000 },
  { label: "7 days", ms: 604_800_000 },
  { label: "30 days", ms: 2_592_000_000 },
  { label: "No expiry", ms: null },
] as const;

export function shareUrl(token: string): string {
  return `${location.origin}${location.pathname}#/s/${token}`;
}

/** ISO expiry for the shares row; null = never expires. */
export function expiresAtIso(ms: number | null, now = Date.now()): string | null {
  return ms == null ? null : new Date(now + ms).toISOString();
}
