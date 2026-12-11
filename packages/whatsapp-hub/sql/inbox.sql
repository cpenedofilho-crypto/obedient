-- Isolated pilot schema; not registered in production migration runner.
create schema whatsapp_hub;
revoke all on schema whatsapp_hub from public;
create table whatsapp_hub.bindings (
 tenant_id text not null check (tenant_id <> ''),
 waba_id text not null check (waba_id <> ''),
 phone_id text primary key check (phone_id <> ''),
 unique (tenant_id, waba_id, phone_id)
);
create table whatsapp_hub.inbox (
 tenant_id text not null, waba_id text not null, phone_id text not null,
 message_id text not null, sender text not null, event_timestamp text not null, kind text not null, text_body text check (text_body is null or kind = 'text'),
 primary key (tenant_id, phone_id, message_id),
 foreign key (tenant_id, waba_id, phone_id) references whatsapp_hub.bindings (tenant_id, waba_id, phone_id)
);
alter table whatsapp_hub.bindings enable row level security;
alter table whatsapp_hub.bindings force row level security;
alter table whatsapp_hub.inbox enable row level security;
alter table whatsapp_hub.inbox force row level security;
-- Tenant context must be set by a trusted server after authorization, never by clients.
create policy bindings_tenant on whatsapp_hub.bindings for select
 using (tenant_id = nullif(current_setting('whatsapp_hub.tenant_id', true), ''));
create policy inbox_read on whatsapp_hub.inbox for select
 using (tenant_id = nullif(current_setting('whatsapp_hub.tenant_id', true), ''));
create policy inbox_insert on whatsapp_hub.inbox for insert
 with check (tenant_id = nullif(current_setting('whatsapp_hub.tenant_id', true), ''));
revoke all on all tables in schema whatsapp_hub from public;

create policy bindings_insert on whatsapp_hub.bindings for insert
 with check (tenant_id = nullif(current_setting('whatsapp_hub.tenant_id', true), ''));
