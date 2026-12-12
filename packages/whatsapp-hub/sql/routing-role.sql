-- Pilot only. Run as schema administrator after inbox.sql.
-- Provision a dedicated login separately; never grant this role to tenant/application users.
create role whatsapp_hub_router nologin;
grant usage on schema whatsapp_hub to whatsapp_hub_router;
grant select on whatsapp_hub.bindings to whatsapp_hub_router;
create policy bindings_router_lookup on whatsapp_hub.bindings for select to whatsapp_hub_router
 using (waba_id = nullif(current_setting('whatsapp_hub.lookup_waba', true), '')
    and phone_id = nullif(current_setting('whatsapp_hub.lookup_phone', true), ''));

-- Restrictive guard intersects all permissive SELECT policies, including tenant context.
create policy bindings_router_guard on whatsapp_hub.bindings as restrictive for select to whatsapp_hub_router
 using (waba_id = nullif(current_setting('whatsapp_hub.lookup_waba', true), '')
    and phone_id = nullif(current_setting('whatsapp_hub.lookup_phone', true), ''));
