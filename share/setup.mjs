#!/usr/bin/env node
// setup.mjs — one-time provisioning of the share-links schema + resolver function.
// Idempotent: re-running skips resources that already exist; deploys only if none active.
//
//   APPWRITE_API_KEY=*** node setup.mjs
//
// Creates: database `shares` -> table `shares` (control plane, owner-only perms),
//          bucket `share-snapshots` (owner-only perms), function `share-resolver`
//          (execute: any — the only guest-reachable door; reads via its injected key).
// Function code lives in ./function/ and is tarred + deployed by this script.

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { AppwriteException, Client, TablesDB, Storage, Functions } from "node-appwrite";
import { InputFile } from "node-appwrite/file";

const DB_ID = "shares";
const TABLE_ID = "shares";
const BUCKET_ID = "share-snapshots";
const FUNCTION_ID = "share-resolver";
const RUNTIME = "node-22";
const ENTRYPOINT = "index.js";
const COMMANDS = "npm install";
const SCOPES = ["rows.read", "files.read"]; // what the function's injected key needs
const PERMS = ["read(\"users\")", "create(\"users\")", "update(\"users\")", "delete(\"users\")"];

const HERE = dirname(fileURLToPath(import.meta.url));

function loadConfig() {
  const cfgPath = join(homedir(), ".pi", "agent", "appwrite-backup.json");
  let raw = {};
  if (existsSync(cfgPath)) raw = JSON.parse(readFileSync(cfgPath, "utf8"));
  if (process.env.APPWRITE_API_KEY) raw.apiKey = process.env.APPWRITE_API_KEY;
  for (const k of ["endpoint", "projectId", "apiKey"]) {
    if (!raw[k]) throw new Error(`config invalid: pass APPWRITE_API_KEY or create ${cfgPath} (see pi-extension)`);
  }
  return raw;
}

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

async function waitReady(tables, tableId, field, expected) {
  let last = -1;
  for (let i = 0; i < 120; i++) {
    const t = await tables.getTable(DB_ID, tableId);
    last = Array.isArray(t[field]) ? t[field].length : 0;
    if (t.enabled && last >= expected) return;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${field} of ${tableId} (have ${last}, want ${expected})`);
}

async function main() {
  const cfg = loadConfig();
  const client = new Client().setEndpoint(cfg.endpoint).setProject(cfg.projectId).setKey(cfg.apiKey);
  const tables = new TablesDB(client);
  const storage = new Storage(client);
  const functions = new Functions(client);
  console.log(`Appwrite ${cfg.endpoint} project ${cfg.projectId}`);

  console.log("\nDatabase:");
  await attempt(`database ${DB_ID}`, () => tables.create(DB_ID, "Shares"));

  console.log(`\nTable ${TABLE_ID}:`);
  await attempt(`table ${TABLE_ID}`, () => tables.createTable(DB_ID, TABLE_ID, "Share links (capability tokens)", PERMS, false));
  await attempt(`column agent (varchar)`, () => tables.createVarcharColumn(DB_ID, TABLE_ID, "agent", 16, false));
  await attempt(`column sessionId (varchar)`, () => tables.createVarcharColumn(DB_ID, TABLE_ID, "sessionId", 64, false));
  await attempt(`column title (varchar)`, () => tables.createVarcharColumn(DB_ID, TABLE_ID, "title", 512, false));
  await attempt(`column expiresAt (datetime)`, () => tables.createDatetimeColumn(DB_ID, TABLE_ID, "expiresAt", false));
  await waitReady(tables, TABLE_ID, "columns", 4);

  console.log("\nBucket:");
  await attempt(`bucket ${BUCKET_ID}`, () =>
    storage.createBucket(BUCKET_ID, "Share snapshots", PERMS, false, true, 30_000_000, ["json"], "none"),
  );

  console.log("\nFunction:");
  const created = await attempt(`function ${FUNCTION_ID}`, () =>
    functions.create(FUNCTION_ID, "Share resolver", RUNTIME, ["any"], [], "", 60, true, true, ENTRYPOINT, COMMANDS, SCOPES),
  );
  const deps = await functions.listDeployments(FUNCTION_ID);
  const active = (deps.deployments || []).some((d) => d.active);
  if (active) {
    console.log("  = deployment (active)");
  } else {
    if (!created && !(deps.deployments || []).length) console.log("  (function pre-existed with no deployment — deploying anyway)");
    const tar = join("/tmp", "share-function.tar.gz");
    execFileSync("tar", ["czf", tar, "-C", join(HERE, "function"), "--exclude", "node_modules", "."]);
    await attempt(`deployment`, () => functions.createDeployment(FUNCTION_ID, InputFile.fromPath(tar), true, ENTRYPOINT, COMMANDS));
    console.log("  waiting for build…");
    for (let i = 0; i < 60; i++) {
      const d = (await functions.listDeployments(FUNCTION_ID)).deployments || [];
      const a = d.find((x) => x.active);
      if (a) { console.log(`  active deployment: ${a.$id} status=${a.status}`); break; }
      await sleep(5000);
      if (i === 59) console.log("  ! build still pending after 5 min — check again before verifying");
    }
  }

  console.log("\nDone. Verify: POST /v1/functions/share-resolver/executions (see plan A5).");
}

main().catch((e) => {
  console.error("\nsetup failed:", e.message);
  process.exit(1);
});
