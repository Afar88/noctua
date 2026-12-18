import { createProviderFromModel } from "@future-agi/omega-core";

export const MODEL_SPEC = process.env.NIGHTSHIFT_MODEL || "google:gemini-3.5-flash-lite";

let cached;
export function crewModel() {
  if (!cached) cached = createProviderFromModel(MODEL_SPEC);
  return cached;
}
