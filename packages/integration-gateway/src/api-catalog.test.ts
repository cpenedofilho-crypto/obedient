import { test } from "node:test";
import assert from "node:assert/strict";
import { apiCatalog, discoverApiCandidates } from "./api-catalog.js";

test("catalog contains twenty unique candidates", () => {
  assert.equal(apiCatalog.length, 20);
  assert.equal(new Set(apiCatalog.map(api => api.id)).size, 20);
});
test("discovery normalizes capability and rejects unknown values", () => {
  assert.deepEqual(discoverApiCandidates(" MUSIC ").map(api => api.id), ["musicbrainz", "itunes"]);
  assert.deepEqual(discoverApiCandidates("unknown"), []);
});
test("all candidates remain pending review with HTTPS documentation", () => {
  for (const api of apiCatalog) {
    assert.equal(api.status, "pending-review");
    assert.equal(new URL(api.documentation).protocol, "https:");
    assert.ok(Object.isFrozen(api));
    assert.ok(Object.isFrozen(api.capabilities));
  }
  assert.ok(Object.isFrozen(apiCatalog));
});
