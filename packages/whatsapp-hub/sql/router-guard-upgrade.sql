-- Upgrade existing WhatsApp Hub installations after routing-role.sql.
-- Execute only in an explicitly authorized environment as schema administrator.
BEGIN;
DROP POLICY IF EXISTS bindings_router_guard ON whatsapp_hub.bindings;
CREATE POLICY bindings_router_guard ON whatsapp_hub.bindings AS RESTRICTIVE FOR SELECT TO whatsapp_hub_router
 USING (waba_id = nullif(current_setting('whatsapp_hub.lookup_waba', true), '')
    AND phone_id = nullif(current_setting('whatsapp_hub.lookup_phone', true), ''));
COMMIT;
