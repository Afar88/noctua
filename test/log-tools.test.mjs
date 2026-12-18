import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logLine } from "../src/tools.mjs";

test("logLine appends parseable JSON lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-test-"));
  const file = join(dir, "log.jsonl");
  logLine(file, { type: "one" });
  logLine(file, { type: "two" });
  const lines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).type, "one");
  assert.equal(JSON.parse(lines[1]).type, "two");
  assert.ok(JSON.parse(lines[0]).at);
});
