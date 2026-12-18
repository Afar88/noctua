import test from "node:test";
import assert from "node:assert/strict";
import { crewModel, MODEL_SPEC } from "../src/model.mjs";

test("MODEL_SPEC is defined", () => {
  assert.equal(typeof MODEL_SPEC, "string");
  assert.ok(MODEL_SPEC.length > 0);
});

test("crewModel returns a provider and caches it", () => {
  const m1 = crewModel();
  const m2 = crewModel();
  assert.ok(m1);
  assert.strictEqual(m1, m2);
});
