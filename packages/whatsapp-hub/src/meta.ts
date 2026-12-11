import type { Binding } from "./routing.js";

type Fetcher = typeof fetch;

/** Read-only verification. Tokens are supplied by a trusted server-side resolver. */
export class MetaCloud {
  constructor(private readonly version: string, private readonly resolveToken: (binding: Binding) => Promise<string>, private readonly request: Fetcher = fetch) {
    if (!/^v[0-9]+\.[0-9]+$/.test(version)) throw new Error("Invalid Graph API version");
  }

  async verifyBinding(binding: Binding): Promise<boolean> {
    if (!binding.tenantId || !/^\d+$/.test(binding.wabaId) || !/^\d+$/.test(binding.phoneId)) return false;
    const token = await this.resolveToken(binding);
    if (!token) throw new Error("Meta credential unavailable");
    const url = new URL("https://graph.facebook.com/" + this.version + "/" + binding.wabaId + "/phone_numbers");
    url.searchParams.set("fields", "id");
    url.searchParams.set("limit", "100");
    // Follow only opaque cursors, never provider-supplied URLs.
    const seen = new Set<string>();
    for (let page = 0; page < 20; page++) {
      let data: { data?: { id?: string }[]; paging?: { next?: string; cursors?: { after?: string } } };
      try {
        const response = await this.request(url.toString(), { method: "GET", headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error("request failed");
        data = await response.json();
        if (!Array.isArray(data.data)) throw new Error("invalid response");
        if (data.data.some(item => item?.id === binding.phoneId)) return true;
      } catch { throw new Error("Meta binding verification failed"); }
      if (!data.paging?.next) return false;
      const cursor = data.paging.cursors?.after;
      if (!cursor || seen.has(cursor)) throw new Error("Invalid Meta pagination");
      seen.add(cursor);
      url.searchParams.set("after", cursor);
    }
    throw new Error("Meta pagination limit exceeded");
  }
}
