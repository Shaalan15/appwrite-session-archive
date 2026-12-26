#!/usr/bin/env node
// setup.mjs — one-time provisioning of the Appwrite schema for pi-appwrite-backup.
// Idempotent: re-running skips resources that already exist.
//
//   node setup.mjs              # create database, tables, columns, indexes, buckets
//   node setup.mjs --backfill   # also sync all existing local sessions afterwards
//
// Requires ~/.pi/agent/appwrite-backup.json with endpoint, projectId, apiKey.

import { AppwriteException } from "node-appwrite";
import { TablesDBIndexType } from "node-appwrite";
import {
  loadConfig,
  loadState,
  makeClients,
  saveState,
  backfillAll,
  DB_ID,
  T_SESSIONS,
  T_MESSAGES,
  T_ARTIFACTS,
  B_SESSIONS,
  B_ARTIFACTS,
} from "./core.mjs";

const PERMS = ["read(\"users\")"];

const SCHEMA = {
  [T_SESSIONS]: {
    name: "Pi sessions (metadata + analytics)",
    columns: [
      ["varchar", "sessionId", { size: 64 }],
      ["varchar", "title", { size: 512 }],
      ["varchar", "deviceId", { size: 64 }],
      ["varchar", "hostname", { size: 128 }],
      ["varchar", "cwd", { size: 512 }],
      ["varchar", "slug", { size: 128 }],
      ["datetime", "startedAt", {}],
      ["datetime", "lastSyncAt", {}],
      ["integer", "entryCount", {}],
      ["integer", "messageCount", {}],
      ["integer", "toolCallCount", {}],
      ["varchar", "models", { size: 512 }],
      ["varchar", "providers", { size: 256 }],
      ["bigint", "totalInput", {}],
      ["bigint", "totalOutput", {}],
      ["bigint", "cacheRead", {}],
      ["bigint", "cacheWrite", {}],
      ["float", "totalCost", {}],
      ["integer", "sizeBytes", {}],
      ["integer", "gzSizeBytes", {}],
      ["varchar", "sha256", { size: 64 }],
      ["varchar", "fileId", { size: 64 }],
      ["integer", "revision", {}],
    ],
    indexes: [
      ["unique", "u_sessions_sessionId", ["sessionId"]],
      ["key", "k_sessions_device", ["deviceId"]],
      ["key", "k_sessions_lastSync", ["lastSyncAt"]],
      ["key", "k_sessions_started", ["startedAt"]],
    ],
  },
  [T_MESSAGES]: {
    name: "Pi session entries (full-text searchable)",
    columns: [
      ["varchar", "sessionId", { size: 64 }],
      ["varchar", "entryId", { size: 32 }],
      ["varchar", "parentId", { size: 32 }],
      ["varchar", "type", { size: 32 }],
      ["varchar", "role", { size: 32 }],
      ["varchar", "toolName", { size: 64 }],
      ["mediumtext", "text", {}],
      ["datetime", "timestamp", {}],
      ["varchar", "model", { size: 128 }],
      ["integer", "inputTokens", {}],
      ["integer", "outputTokens", {}],
      ["float", "costTotal", {}],
      ["boolean", "hasImage", {}],
    ],
    indexes: [
      ["key", "k_messages_session", ["sessionId"]],
      ["key", "k_messages_role", ["role"]],
      ["key", "k_messages_tool", ["toolName"]],
      ["key", "k_messages_time", ["timestamp"]],
      ["fulltext", "f_messages_text", ["text"]],
    ],
  },
  [T_ARTIFACTS]: {
    name: "Pi session artifacts (files written/edited)",
    columns: [
      ["varchar", "sessionId", { size: 64 }],
      ["varchar", "path", { size: 768 }],
      ["varchar", "op", { size: 16 }],
      ["varchar", "source", { size: 16 }],
      ["integer", "sizeBytes", {}],
      ["varchar", "sha256", { size: 64 }],
      ["varchar", "fileId", { size: 64 }],
      ["datetime", "timestamp", {}],
    ],
    indexes: [
      ["key", "k_artifacts_session", ["sessionId"]],
      ["key", "k_artifacts_path", ["path"]],
      ["key", "k_artifacts_sha", ["sha256"]],
    ],
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isExists(e) {
  return e instanceof AppwriteException && (e.code === 409 || /already exists|duplicate|unique/i.test(e.message || ""));
}

async function attempt(label, fn) {
  try {
    await fn();
    console.log(`  + ${label}`);
    return true;
  } catch (e) {
    if (isExists(e)) {
      console.log(`  = ${label} (exists)`);
      return false;
    }
    console.error(`  ! ${label}: ${e.message}`);
    throw e;
  }
}

async function waitReady(tables, tableId, kind, expected) {
  const field = kind === "indexes" ? "indexes" : "columns";
  let last = -1;
  for (let i = 0; i < 120; i++) {
    const t = await tables.getTable(DB_ID, tableId);
    const have = Array.isArray(t[field]) ? t[field].length : 0;
    last = have;
    if (t.enabled && have >= expected) return;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${field} of ${tableId} (have ${last}, want ${expected})`);
}

async function main() {
  const cfg = loadConfig();
  const { tables, storage } = makeClients(cfg);
  console.log(`Appwrite ${cfg.endpoint} project ${cfg.projectId}`);

  console.log("\nBuckets:");
  await attempt(`bucket ${B_SESSIONS}`, () =>
    storage.createBucket(B_SESSIONS, "Pi session transcripts", PERMS, false, true, 30_000_000, ["gz"], "gzip", true),
  );
  await attempt(`bucket ${B_ARTIFACTS}`, () =>
    storage.createBucket(B_ARTIFACTS, "Pi session artifacts", PERMS, false, true, 30_000_000),
  );

  console.log("\nDatabase:");
  await attempt(`database ${DB_ID}`, () => tables.create(DB_ID, "Pi Backups"));

  for (const [tableId, spec] of Object.entries(SCHEMA)) {
    console.log(`\nTable ${tableId}:`);
    await attempt(`table ${tableId}`, () => tables.createTable(DB_ID, tableId, spec.name, PERMS, false));
    for (const [kind, key, opts] of spec.columns) {
      const req = true; // columns are nullable-by-default in our writer; required=false keeps upserts flexible
      const label = `column ${key} (${kind})`;
      await attempt(label, async () => {
        switch (kind) {
          case "varchar":
            return tables.createVarcharColumn(DB_ID, tableId, key, opts.size, false);
          case "mediumtext":
            return tables.createMediumtextColumn(DB_ID, tableId, key, false);
          case "integer":
            return tables.createIntegerColumn(DB_ID, tableId, key, false);
          case "bigint":
            return tables.createBigIntColumn(DB_ID, tableId, key, false);
          case "float":
            return tables.createFloatColumn(DB_ID, tableId, key, false);
          case "datetime":
            return tables.createDatetimeColumn(DB_ID, tableId, key, false);
          case "boolean":
            return tables.createBooleanColumn(DB_ID, tableId, key, false);
          default:
            throw new Error(`unknown column kind ${kind}`);
        }
      });
    }
    await waitReady(tables, tableId, "columns", spec.columns.length);
    for (const [type, key, cols] of spec.indexes) {
      await attempt(`index ${key} (${type})`, () =>
        tables.createIndex(DB_ID, tableId, key, type === "unique" ? TablesDBIndexType.Unique : type === "fulltext" ? TablesDBIndexType.Fulltext : TablesDBIndexType.Key, cols),
      );
    }
    await waitReady(tables, tableId, "indexes", spec.indexes.length);
  }

  console.log("\nSchema ready.");

  if (process.argv.includes("--backfill")) {
    const state = loadState();
    console.log("\nBackfilling local sessions…");
    const res = await backfillAll(cfg, state, (i, n, file, r) => {
      if (i % 10 === 0 || r.status === "failed") {
        console.log(`  [${i}/${n}] ${r.status === "failed" ? "FAILED" : r.status} ${file}${r.error ? ": " + r.error : ""}`);
      }
    });
    console.log(`\nBackfill: ${res.synced} synced, ${res.unchanged} unchanged, ${res.failed} failed (of ${res.total})`);
    saveState(state);
  }

  console.log("\nDone. Restart pi and try /backup.");
}

main().catch((e) => {
  console.error("\nsetup failed:", e.message);
  process.exit(1);
});
