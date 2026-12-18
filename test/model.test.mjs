import test from "node:test";
import assert from "node:assert/strict";
import { crewModel, MODEL_SPEC } from "../src/model.mjs";

test("MODEL_SPEC is defined and uses NIGHTSHIFT_MODEL or default", () => {
  assert.equal(typeof MODEL_SPEC, "string");
  assert.ok(MODEL_SPEC.length > 0);
});

test("crewModel returns a provider and caches it", () => {
  const model1 = crewModel();
  assert.ok(model1);
  const model2 = crewModel();
  assert.equal(model1, model2);
});
