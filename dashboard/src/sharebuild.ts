/** Snapshot builder: assembles the point-in-time JSON a share link serves. Pure orchestration
 *  over injected fetchers so it is testable without network. */

export const ARTIFACT_TEXT_CAP = 512 * 1024;   // matches store.ts display cap
export const MEDIA_CAP = 2 * 1024 * 1024;      // matches pi-extension maxArtifactBytes default
export const SNAPSHOT_CAP = 25 * 1024 * 1024;  // bucket max is 30 MB
export const IMG_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

export type Fetchers = {
  transcript: (agent: string, fileId: string) => Promise<any[]>;
  artifactText: (agent: string, fileId: string) => Promise<string>;
  mediaBlob: (agent: string, fileId: string) => Promise<Blob>;
};

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(bin)}`;
}

export async function buildSnapshot(row: any, artifacts: any[], media: any[], f: Fetchers): Promise<string> {
  const entries = await f.transcript(row.agent, row.fileId);
  const snap = {
    agent: row.agent,
    sessionId: row.sessionId,
    title: row.title || "",
    startedAt: row.startedAt || null,
    endedAt: row.endedAt || null,
    cwd: row.cwd || null,
    models: row.models || null,
    entries,
    artifacts: await Promise.all(artifacts.map(async (a) => {
      if (IMG_RE.test(a.path || "")) {
        let dataUrl: string | null = null;
        if ((a.sizeBytes || 0) <= MEDIA_CAP) {
          const blob = await f.mediaBlob(row.agent, a.fileId);
          dataUrl = blob.size > MEDIA_CAP ? null : await blobToDataUrl(blob);
        }
        return { path: a.path, op: a.op, source: a.source, sizeBytes: a.sizeBytes, text: null, dataUrl };
      }
      return {
        path: a.path, op: a.op, source: a.source, sizeBytes: a.sizeBytes,
        text: (a.sizeBytes || 0) > ARTIFACT_TEXT_CAP ? null : await f.artifactText(row.agent, a.fileId),
        dataUrl: null,
      };
    })),
    media: await Promise.all(media.map(async (m) => {
      let dataUrl: string | null = null;
      if ((m.sizeBytes || 0) <= MEDIA_CAP) {
        const blob = await f.mediaBlob(row.agent, m.fileId);
        dataUrl = blob.size > MEDIA_CAP ? null : await blobToDataUrl(blob);
      }
      return { name: m.name, kind: m.kind, mime: m.mime || "", entryId: m.entryId, fileId: m.fileId, dataUrl };
    })),
  };
  const json = JSON.stringify(snap);
  if (json.length > SNAPSHOT_CAP) throw new Error("snapshot too large to share");
  return json;
}
