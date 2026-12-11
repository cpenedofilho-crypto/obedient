import { createHmac, timingSafeEqual } from "node:crypto";

/** Authenticate the exact raw request bytes before parsing JSON. */
export function verifyWebhook(raw: Uint8Array, signature: string | null, appSecret: string): boolean {
  if (!appSecret || !signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHmac("sha256", appSecret).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"));
}

export function verifyChallenge(mode: string | null, token: string | null, challenge: string | null, expectedToken: string): string | null {
  if (mode !== "subscribe" || !expectedToken || !token || !challenge) return null;
  const a = Buffer.from(token), b = Buffer.from(expectedToken);
  return a.length === b.length && timingSafeEqual(a, b) ? challenge : null;
}
