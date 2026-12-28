import { test } from "node:test";
import assert from "node:assert/strict";
import { planArtifacts } from "./core.mjs";

const cfg = { ignoreDirs: ["node_modules", ".git"] };

const call = (id, name, args) => ({
  type: "message", timestamp: "2027-01-01T00:00:00.000Z",
  message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] },
});
const result = (callId, toolName, text) => ({
  type: "message", timestamp: "2027-01-01T00:00:01.000Z",
  message: { role: "toolResult", toolCallId: callId, toolName, content: [{ type: "text", text }] },
});

test("browser_screenshot results join the artifact plan", () => {
  const entries = [
    call("c1", "browser_screenshot", { format: "jpeg", quality: 85 }),
    result("c1", "browser_screenshot", "Screenshot saved: /tmp/pi-browser-screenshot-x-1.jpeg\nImage scale: 1.50 image px per CSS px"),
  ];
  const plan = planArtifacts(entries, "/work", cfg);
  assert.ok(plan.has("/tmp/pi-browser-screenshot-x-1.jpeg"), "screenshot path missing from plan");
  assert.equal(plan.get("/tmp/pi-browser-screenshot-x-1.jpeg").op, "screenshot");
});

test("screenshot call without a saved-path result is skipped", () => {
  const entries = [call("c2", "browser_screenshot", { format: "png" })];
  assert.equal(planArtifacts(entries, "/work", cfg).size, 0);
});

test("write/edit behavior unchanged", () => {
  const entries = [
    call("c3", "write", { path: "/work/out.md", content: "hello" }),
    call("c4", "edit", { path: "node_modules/skip.md", edits: [{ oldText: "a", newText: "b" }] }),
  ];
  const plan = planArtifacts(entries, "/work", cfg);
  assert.equal(plan.get("/work/out.md").op, "write");
  assert.equal(plan.get("/work/out.md").transcript, "hello");
  assert.ok(!plan.has("/work/node_modules/skip.md"), "ignored dirs must stay ignored");
});
