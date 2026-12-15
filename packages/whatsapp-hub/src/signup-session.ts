/** Server-side boundary for Embedded Signup. Persist only a digest of the state. */
import { createHash, randomBytes } from "node:crypto";

export interface SignupSessionStore {
  insert(session: { digest: string; actorId: string; tenantId: string; expiresAt: number }): Promise<void>;
  /** Must atomically consume an unused, unexpired matching row using database time.
   * Never implement as separate read and update operations. */
  consume(digest: string, actorId: string, tenantId: string): Promise<boolean>;
}

const digest = (state: string) => createHash("sha256").update(state).digest("hex");

export class SignupSessions {
  constructor(
    private readonly store: SignupSessionStore,
    private readonly authorize: (actorId: string, tenantId: string) => Promise<boolean>,
  ) {}

  async issue(actorId: string, tenantId: string): Promise<string | null> {
    if (!actorId || !tenantId || !await this.authorize(actorId, tenantId)) return null;
    const state = randomBytes(32).toString("hex");
    await this.store.insert({ digest: digest(state), actorId, tenantId, expiresAt: Date.now() + 600_000 });
    return state;
  }

  async consume(state: string, actorId: string, tenantId: string): Promise<boolean> {
    if (!/^[a-f0-9]{64}$/.test(state) || !actorId || !tenantId) return false;
    if (!await this.authorize(actorId, tenantId)) return false;
    return this.store.consume(digest(state), actorId, tenantId);
  }
}
