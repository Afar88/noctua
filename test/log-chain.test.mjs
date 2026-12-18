import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logLine, verifyLogChain } from "../src/tools.mjs";

test("hash-chained log verifies clean and detects tampering", () => {
  const dir = mkdtempSync(join(tmpdir(), "noctua-test-"));
  const file = join(dir, "log.jsonl");
  logLine(file, { type: "one" });
  logLine(file, { type: "two" });
  logLine(file, { type: "three" });
  const clean = verifyLogChain(file);
  assert.equal(clean.ok, true);
  assert.equal(clean.entries, 3);
  // tamper: sneak a forged line in the middle
  const forged = JSON.stringify({ at: new Date().toISOString(), prev: "x".repeat(64), type: "forged" });
  appendFileSync(file, forged + "\n");
  const dirty = verifyLogChain(file);
  assert.equal(dirty.ok, false);
});
