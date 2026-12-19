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
-- Trusted server-only group role; provision a separate login outside this migration.
DO $role$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'whatsapp_hub_signup') THEN
    CREATE ROLE whatsapp_hub_signup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'whatsapp_hub_signup'
    AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
    RAISE EXCEPTION 'unsafe signup role';
  END IF;
END $role$;
GRANT USAGE ON SCHEMA whatsapp_hub TO whatsapp_hub_signup;
REVOKE ALL ON whatsapp_hub.signup_sessions FROM whatsapp_hub_signup;
GRANT SELECT (digest, actor_id, tenant_id, expires_at, consumed_at),
  INSERT (digest, actor_id, tenant_id, expires_at), UPDATE (consumed_at)
  ON whatsapp_hub.signup_sessions TO whatsapp_hub_signup;
DROP POLICY IF EXISTS signup_scope ON whatsapp_hub.signup_sessions;
DROP POLICY IF EXISTS signup_guard ON whatsapp_hub.signup_sessions;
CREATE POLICY signup_scope ON whatsapp_hub.signup_sessions TO whatsapp_hub_signup
  USING (actor_id = nullif(current_setting('whatsapp_hub.signup_actor', true), '')
    AND tenant_id = nullif(current_setting('whatsapp_hub.signup_tenant', true), ''))
  WITH CHECK (actor_id = nullif(current_setting('whatsapp_hub.signup_actor', true), '')
    AND tenant_id = nullif(current_setting('whatsapp_hub.signup_tenant', true), ''));
CREATE POLICY signup_guard ON whatsapp_hub.signup_sessions AS RESTRICTIVE TO whatsapp_hub_signup
  USING (actor_id = nullif(current_setting('whatsapp_hub.signup_actor', true), '')
    AND tenant_id = nullif(current_setting('whatsapp_hub.signup_tenant', true), ''))
  WITH CHECK (actor_id = nullif(current_setting('whatsapp_hub.signup_actor', true), '')
    AND tenant_id = nullif(current_setting('whatsapp_hub.signup_tenant', true), ''));
-- Context is set by the trusted backend after application authorization, not by clients.

-- Atomic consumption contract for the backend adapter:
-- UPDATE whatsapp_hub.signup_sessions SET consumed_at = clock_timestamp()
-- WHERE digest = $1 AND actor_id = $2 AND tenant_id = $3
-- AND consumed_at IS NULL AND expires_at > clock_timestamp()
-- RETURNING digest;
COMMIT;
