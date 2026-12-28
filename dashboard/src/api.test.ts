import { describe, test, expect, vi, beforeEach } from "vitest";
import * as api from "./api";

const EP = "https://appwrite.example.com/v1"; // config.ts fallback (no env in tests)
const calls: { url: string; method: string; headers: any; body: any; credentials: string }[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: any, init: any = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {}, body: init.body, credentials: init.credentials });
    return { ok: true, status: 200, json: async () => ({ rows: [], total: 0, responseStatusCode: 200, responseBody: JSON.stringify({ status: "ok", snapshot: { agent: "pi" } }) }) };
  });
});

const TOKEN = "deadbeefdeadbeefdeadbeefdeadbeef";

describe("resolveShare (guest)", () => {
  test("posts to executions with body field, no session header, credentials omit", async () => {
    await api.resolveShare(TOKEN);
    expect(calls[0].url).toBe(`${EP}/functions/share-resolver/executions`);
    expect(calls[0].method).toBe("POST");
    expect(JSON.parse(calls[0].body)).toEqual({ body: JSON.stringify({ token: TOKEN }), async: false });
    expect(calls[0].credentials).toBe("omit");
    expect(calls[0].headers["X-Appwrite-Session"]).toBeUndefined();
  });
  test("maps status codes", async () => {
    const cases = [[200, "ok"], [410, "expired"], [404, "notfound"], [400, "badtoken"]] as const;
    for (const [code, want] of cases) {
      calls.length = 0;
      vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => ({ responseStatusCode: code, responseBody: JSON.stringify(code === 200 ? { status: "ok", snapshot: { x: 1 } } : { status: want }) }) }));
      const r = await api.resolveShare(TOKEN);
      expect(r.status).toBe(want);
      if (code === 200) expect((r as any).snapshot).toEqual({ x: 1 });
    }
  });
});

describe("owner CRUD", () => {
  test("createShareFile posts FormData with token id + users perm", async () => {
    await api.createShareFile(TOKEN, '{"a":1}');
    expect(calls[0].url).toBe(`${EP}/storage/buckets/share-snapshots/files`);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toBeInstanceOf(FormData);
    expect(calls[0].body.get("fileId")).toBe(TOKEN);
    expect(calls[0].body.get("permissions[]")).toBe('read("users")');
    expect(await (calls[0].body.get("file") as Blob).text()).toContain("1");
    expect((calls[0].body.get("file") as File).name).toContain(".json"); // bucket only accepts .json extensions
  });
  test("createShareRow posts row with token id + users perm", async () => {
    await api.createShareRow(TOKEN, { agent: "pi", sessionId: "s1", title: "t", expiresAt: null });
    expect(calls[0].url).toBe(`${EP}/tablesdb/shares/tables/shares/rows`);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].credentials).toBe("include"); // session cookie must ride on writes
    expect(JSON.parse(calls[0].body)).toEqual({
      rowId: TOKEN,
      data: { agent: "pi", sessionId: "s1", title: "t", expiresAt: null },
      permissions: ['read("users")'],
    });
  });
  test("deleteShare deletes row then file", async () => {
    await api.deleteShare(TOKEN);
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["DELETE", `${EP}/tablesdb/shares/tables/shares/rows/${TOKEN}`],
      ["DELETE", `${EP}/storage/buckets/share-snapshots/files/${TOKEN}`],
    ]);
  });
  test("listShares lists rows", async () => {
    await api.listShares();
    expect(calls[0].url).toContain(`${EP}/tablesdb/shares/tables/shares/rows`);
    expect(calls[0].method).toBe("GET");
  });
});
