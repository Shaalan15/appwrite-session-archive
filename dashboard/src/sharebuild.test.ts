import { describe, test, expect } from "vitest";
import { buildSnapshot, blobToDataUrl, ARTIFACT_TEXT_CAP, MEDIA_CAP, type Fetchers } from "./sharebuild";

const row = { agent: "pi", sessionId: "sess-1", title: "My chat", startedAt: "2027-01-01T00:00:00.000Z", endedAt: null, cwd: "/x", models: "m", fileId: "f1" };
const fetchers = (mediaSize: number): Fetchers => ({
  transcript: async () => [{ type: "message", role: "user", content: "hi" }],
  artifactText: async () => "hello",
  mediaBlob: async () => new Blob(["x".repeat(mediaSize)], { type: "image/png" }),
});

test("shape matches contract", async () => {
  const snap = JSON.parse(await buildSnapshot(row, [{ path: "/a.md", op: "write", source: "pi", sizeBytes: 5, fileId: "f2" }], [{ name: "p.png", kind: "image", mime: "image/png", entryId: "e1", fileId: "f3" }], fetchers(10)));
  expect(snap).toMatchObject({ agent: "pi", sessionId: "sess-1", title: "My chat", startedAt: "2027-01-01T00:00:00.000Z", cwd: "/x", models: "m" });
  expect(snap.entries).toEqual([{ type: "message", role: "user", content: "hi" }]);
  expect(snap.artifacts[0]).toEqual({ path: "/a.md", op: "write", source: "pi", sizeBytes: 5, text: "hello", dataUrl: null });
  expect(snap.media[0].dataUrl).toMatch(/^data:image\/png;base64,/);
  expect(snap.media[0]).toMatchObject({ name: "p.png", kind: "image", entryId: "e1" });
});

test("oversize artifact -> text null (not fetched)", async () => {
  const f = fetchers(10);
  let fetched = false;
  const snap = JSON.parse(await buildSnapshot(row, [{ path: "/big.md", op: "write", source: "pi", sizeBytes: ARTIFACT_TEXT_CAP + 1, fileId: "f2" }], [], { ...f, artifactText: async () => { fetched = true; return "x"; } }));
  expect(snap.artifacts[0].text).toBe(null);
  expect(fetched).toBe(false);
});

test("oversize media -> dataUrl null", async () => {
  const snap = JSON.parse(await buildSnapshot(row, [], [{ name: "big.png", kind: "image", mime: "image/png", entryId: "e1", fileId: "f3" }], fetchers(MEDIA_CAP + 1)));
  expect(snap.media[0].dataUrl).toBe(null);
});

test("total over 25 MB throws", async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ path: `/a${i}.md`, op: "write", source: "pi", sizeBytes: 450_000, fileId: "f" + i }));
  const f: Fetchers = { ...fetchers(10), artifactText: async () => "x".repeat(450_000) };
  await expect(buildSnapshot(row, many, [], f)).rejects.toThrow("snapshot too large to share");
});

test("image artifacts become dataUrls, not text", async () => {
  const f = fetchers(10);
  const snap = JSON.parse(await buildSnapshot(row, [{ path: "/tmp/shot.jpeg", op: "screenshot", source: "disk", sizeBytes: 100, fileId: "f9" }], [], f));
  expect(snap.artifacts[0].dataUrl).toMatch(/^data:;base64,|^data:image\//);
  expect(snap.artifacts[0].text).toBe(null);
});

test("blobToDataUrl round-trips", async () => {
  const url = await blobToDataUrl(new Blob(["hi"], { type: "text/plain" }));
  expect(url).toBe("data:text/plain;base64,aGk=");
});
