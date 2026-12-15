-- Apply only in an authorized test environment; requires whatsapp_hub schema.
BEGIN;
CREATE TABLE IF NOT EXISTS whatsapp_hub.signup_sessions (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  actor_id text NOT NULL CHECK (actor_id <> ''),
  tenant_id text NOT NULL CHECK (tenant_id <> ''),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
ALTER TABLE whatsapp_hub.signup_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_hub.signup_sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON whatsapp_hub.signup_sessions FROM PUBLIC;
-- No client policies or grants: deny access by default.
-- A dedicated backend role and its policies must be provisioned separately.
-- Atomic consumption contract for the backend adapter:
-- UPDATE whatsapp_hub.signup_sessions SET consumed_at = clock_timestamp()
-- WHERE digest = $1 AND actor_id = $2 AND tenant_id = $3
-- AND consumed_at IS NULL AND expires_at > clock_timestamp()
-- RETURNING digest;
COMMIT;
