import type { SignupSessionStore } from "./signup-session.js";

/** Supply a dedicated server-only database connection with explicit RLS policies.
 * No browser credentials or implicit privilege escalation. */
export interface SignupSessionDatabase {
  query(sql: string, params: unknown[]): Promise<{ rows: unknown[] }>;
}

export class PostgresSignupSessionStore implements SignupSessionStore {
  constructor(private readonly db: SignupSessionDatabase) {}

  async insert(session: { digest: string; actorId: string; tenantId: string; expiresAt: number }): Promise<void> {
    await this.db.query(
      "INSERT INTO whatsapp_hub.signup_sessions (digest, actor_id, tenant_id, expires_at) VALUES ($1, $2, $3, to_timestamp($4::double precision / 1000))",
      [session.digest, session.actorId, session.tenantId, session.expiresAt],
    );
  }

  async consume(digest: string, actorId: string, tenantId: string): Promise<boolean> {
    const result = await this.db.query(
      "UPDATE whatsapp_hub.signup_sessions SET consumed_at = clock_timestamp() WHERE digest = $1 AND actor_id = $2 AND tenant_id = $3 AND consumed_at IS NULL AND expires_at > clock_timestamp() RETURNING digest",
      [digest, actorId, tenantId],
    );
    return result.rows.length === 1;
  }
}
