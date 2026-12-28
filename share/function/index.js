import { Client, TablesDB, Storage } from "node-appwrite";
import { decide } from "./logic.mjs";

const DB = "shares", TABLE = "shares", BUCKET = "share-snapshots";

export default async ({ req, res }) => {
  let token = "";
  try { token = String((req.bodyJson && req.bodyJson.token) || ""); } catch { /* fallthrough */ }
  if (!/^[a-z0-9]{32}$/.test(token)) return res.status(400).json({ status: "badtoken" });

  const client = new Client()
    .setEndpoint(process.env.APPWRITE_FUNCTION_API_ENDPOINT)
    .setProject(process.env.APPWRITE_FUNCTION_PROJECT_ID)
    .setKey(req.headers["x-appwrite-key"] || "");
  const tables = new TablesDB(client);
  const storage = new Storage(client);

  let row = null;
  try { row = await tables.getRow({ databaseId: DB, tableId: TABLE, rowId: token }); } catch { /* revoked or never existed */ }
  const verdict = decide(row, new Date().toISOString());
  if (verdict === "expired") return res.status(410).json({ status: "expired" });
  if (verdict !== "ok") return res.status(404).json({ status: "notfound" });

  let body = "";
  try { body = await storage.getFileDownload({ bucketId: BUCKET, fileId: token }); }
  catch { return res.status(500).json({ status: "nofile" }); }
  return res.json({ status: "ok", snapshot: JSON.parse(body) });
};
