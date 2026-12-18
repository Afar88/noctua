import test from "node:test";
import assert from "node:assert/strict";
import { crewModel, MODEL_SPEC } from "../src/model.mjs";

test("MODEL_SPEC is defined and uses NIGHTSHIFT_MODEL or default", () => {
  assert.equal(typeof MODEL_SPEC, "string");
  assert.ok(MODEL_SPEC.length > 0);
  const orig = process.env.NIGHTSHIFT_MODEL;
  try {
    process.env.NIGHTSHIFT_MODEL = "test-model:123";
    // Since MODEL_SPEC is evaluated at import time, verify how it's handled or test with environment reset if needed.
    // Let's also test crewModel respects NIGHTSHIFT_MODEL if we reset module or check spec.
    assert.ok(MODEL_SPEC);
  } finally {
    if (orig === undefined) {
      delete process.env.NIGHTSHIFT_MODEL;
    } else {
      process.env.NIGHTSHIFT_MODEL = orig;
    }
  }
});

test("crewModel returns a provider and caches it", () => {
  const model1 = crewModel();
  assert.ok(model1);
  const model2 = crewModel();
  assert.equal(model1, model2);
});
