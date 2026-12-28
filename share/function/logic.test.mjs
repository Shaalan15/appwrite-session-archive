import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "./logic.mjs";

const NOW = "2027-01-01T12:00:00.000Z";
test("missing row -> notfound", () => assert.equal(decide(null, NOW), "notfound"));
test("no expiry -> ok", () => assert.equal(decide({ expiresAt: null }, NOW), "ok"));
test("future expiry -> ok", () => assert.equal(decide({ expiresAt: "2027-01-01T12:00:01.000Z" }, NOW), "ok"));
test("past expiry -> expired", () => assert.equal(decide({ expiresAt: "2026-12-31T12:00:00.000Z" }, NOW), "expired"));
test("exact expiry instant -> expired", () => assert.equal(decide({ expiresAt: NOW }, NOW), "expired"));
