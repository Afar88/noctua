#!/usr/bin/env node
// Zero-dependency verifier for the hash-chained run log — same algorithm as
// src/tools.mjs verifyLogChain, minus the Omega dependency, so anyone can check
// the receipts on a fresh clone without installing anything.
// Usage: node verify.mjs [path-to-log]   (default: runs/noctua/noctua-log.jsonl)
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const path = process.argv[2] || "runs/noctua/noctua-log.jsonl";
const GENESIS = "0".repeat(64);
const lines = readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
let expect = GENESIS;
for (const [index, line] of lines.entries()) {
  const parsed = JSON.parse(line);
  if (parsed.prev !== expect) {
    console.log(JSON.stringify({ ok: false, brokenAt: index }));
    process.exit(1);
  }
  expect = createHash("sha256").update(line).digest("hex");
}
console.log(JSON.stringify({ ok: true, entries: lines.length, head: expect }, null, 2));
