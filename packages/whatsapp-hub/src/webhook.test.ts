import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyWebhook, verifyChallenge } from "./webhook.js";

test("accepts authentic raw bytes and rejects tampering", () => {
  const raw = Buffer.from('{"object":"whatsapp_business_account"}');
  const sig = "sha256=" + createHmac("sha256", "test-secret").update(raw).digest("hex");
  assert.equal(verifyWebhook(raw, sig, "test-secret"), true);
  assert.equal(verifyWebhook(Buffer.from("{}"), sig, "test-secret"), false);
  assert.equal(verifyWebhook(raw, "sha256=00", "test-secret"), false);
  assert.equal(verifyWebhook(raw, sig, ""), false);
  assert.equal(verifyWebhook(raw, null, "test-secret"), false);
});
test("challenge requires correct mode and configured token", () => {
  assert.equal(verifyChallenge("subscribe", "token", "123", "token"), "123");
  assert.equal(verifyChallenge("subscribe", "wrong", "123", "token"), null);
  assert.equal(verifyChallenge("other", "token", "123", "token"), null);
  assert.equal(verifyChallenge("subscribe", "", "123", ""), null);
});
