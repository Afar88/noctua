import test from "node:test";
import assert from "node:assert/strict";
import { crewModel, MODEL_SPEC } from "../src/model.mjs";

test("MODEL_SPEC is defined and non-empty string", () => {
  assert.equal(typeof MODEL_SPEC, "string");
  assert.ok(MODEL_SPEC.length > 0);
});

test("crewModel returns a provider and caches it", () => {
  const m1 = crewModel();
  const m2 = crewModel();
  assert.ok(m1);
  assert.strictEqual(m1, m2);
});

test("MODEL_SPEC respects NIGHTSHIFT_MODEL environment variable or default", () => {
  if (process.env.NIGHTSHIFT_MODEL) {
    assert.equal(MODEL_SPEC, process.env.NIGHTSHIFT_MODEL);
  } else {
    assert.equal(MODEL_SPEC, "google:gemini-3.5-flash-lite");
  }
});

test("crewModel caching handles module re-imports or reset behavior / multiple calls", () => {
  // Verify multiple calls consistently return the exact same cached instance
  const instanceA = crewModel();
  const instanceB = crewModel();
  assert.strictEqual(instanceA, instanceB);
});

