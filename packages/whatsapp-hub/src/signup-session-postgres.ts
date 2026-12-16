import type { SignupSessionStore } from "./signup-session.js";

/** Supply a dedicated server-only database connection with explicit RLS policies.
 * No browser credentials or implicit privilege escalation. */
export interface SignupSessionConnection {
  query(sql: string, params: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The provider must pin one connection and commit or roll back the callback.
 * Use a dedicated login with membership in whatsapp_hub_signup. */
export interface SignupSessionDatabase {
  transaction<T>(work: (connection: SignupSessionConnection) => Promise<T>): Promise<T>;
}

export class PostgresSignupSessionStore implements SignupSessionStore {
  constructor(private readonly db: SignupSessionDatabase) {}

  private scoped<T>(actorId: string, tenantId: string, work: (connection: SignupSessionConnection) => Promise<T>): Promise<T> {
    return this.db.transaction(async connection => {
      await connection.query("SET LOCAL ROLE whatsapp_hub_signup", []);
      await connection.query("SELECT set_config('whatsapp_hub.signup_actor', $1, true), set_config('whatsapp_hub.signup_tenant', $2, true)", [actorId, tenantId]);
      return work(connection);
    });
  }

  async insert(session: { digest: string; actorId: string; tenantId: string; expiresAt: number }): Promise<void> {
    await this.scoped(session.actorId, session.tenantId, connection => connection.query(
      "INSERT INTO whatsapp_hub.signup_sessions (digest, actor_id, tenant_id, expires_at) VALUES ($1, $2, $3, to_timestamp($4::double precision / 1000))",
      [session.digest, session.actorId, session.tenantId, session.expiresAt],
    ));
  }

  async consume(digest: string, actorId: string, tenantId: string): Promise<boolean> {
    const result = await this.scoped(actorId, tenantId, connection => connection.query(
      "UPDATE whatsapp_hub.signup_sessions SET consumed_at = clock_timestamp() WHERE digest = $1 AND actor_id = $2 AND tenant_id = $3 AND consumed_at IS NULL AND expires_at > clock_timestamp() RETURNING digest",
      [digest, actorId, tenantId],
    ));
    return result.rows.length === 1;
  }
}
