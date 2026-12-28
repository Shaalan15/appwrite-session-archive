import { Client, TablesDB, Storage } from "node-appwrite";
import { decide } from "./logic.mjs";

const DB = "shares", TABLE = "shares", BUCKET = "share-snapshots";

// node-22 runtimes return native Response objects (res.status() is not a thing here).
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

const safeParse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const get = (fn) => { try { return fn(); } catch { return null; } };
const grab = (v) => {
  const o = typeof v === "string" ? safeParse(v) : v;
  return o && o.token ? String(o.token) : "";
};

export default async ({ req, log }) => {
  let token = grab(get(() => req.bodyJson)) || grab(get(() => req.bodyText)) || grab(req.payload) || grab(req.data);
  log(`token=${token || "(none)"}`);
  if (!/^[a-z0-9]{32}$/.test(token)) return json({ status: "badtoken" }, 400);

  const client = new Client()
    .setEndpoint(process.env.APPWRITE_FUNCTION_API_ENDPOINT)
    .setProject(process.env.APPWRITE_FUNCTION_PROJECT_ID)
    .setKey(req.headers["x-appwrite-key"] || "");
  const tables = new TablesDB(client);
  const storage = new Storage(client);

  let row = null;
  try { row = await tables.getRow({ databaseId: DB, tableId: TABLE, rowId: token }); } catch { /* revoked or never existed */ }
  const verdict = decide(row, new Date().toISOString());
  if (verdict === "expired") return json({ status: "expired" }, 410);
  if (verdict !== "ok") return json({ status: "notfound" }, 404);

  let body = "";
  try { body = await storage.getFileDownload({ bucketId: BUCKET, fileId: token }); }
  catch { return json({ status: "nofile" }, 500); }
  return json({ status: "ok", expiresAt: row.expiresAt || null, snapshot: JSON.parse(body) });
};
