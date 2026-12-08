-- Staging candidate only. Apply through a reviewed migration; never expose to client roles.
CREATE SCHEMA IF NOT EXISTS intelligence_economy;
CREATE TABLE intelligence_economy.budget_accounts (
  tenant_id text PRIMARY KEY CHECK (length(trim(tenant_id)) > 0),
  limit_micros bigint NOT NULL CHECK (limit_micros BETWEEN 0 AND 9007199254740991),
  spent_micros numeric NOT NULL DEFAULT 0 CHECK (spent_micros >= 0)
);
CREATE TABLE intelligence_economy.budget_reservations (
  tenant_id text NOT NULL REFERENCES intelligence_economy.budget_accounts(tenant_id),
  reservation_id text NOT NULL CHECK (length(trim(reservation_id)) > 0),
  amount_micros bigint NOT NULL CHECK (amount_micros BETWEEN 0 AND 9007199254740991),
  state text NOT NULL DEFAULT 'held' CHECK (state IN ('held','settled','released')),
  actual_micros bigint CHECK (actual_micros BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (tenant_id, reservation_id),
  CHECK ((state = 'settled') = (actual_micros IS NOT NULL))
);
ALTER TABLE intelligence_economy.budget_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence_economy.budget_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON SCHEMA intelligence_economy FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA intelligence_economy FROM PUBLIC;
-- All writers must lock the account row first, in the same transaction.
CREATE FUNCTION intelligence_economy.reserve_budget(p_tenant text, p_id text, p_amount bigint)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE available numeric;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 OR p_amount > 9007199254740991 THEN
    RAISE EXCEPTION 'Invalid reservation amount';
  END IF;
  SELECT limit_micros - spent_micros INTO STRICT available
    FROM intelligence_economy.budget_accounts WHERE tenant_id = p_tenant FOR UPDATE;
  SELECT available - COALESCE(sum(amount_micros),0) INTO available
    FROM intelligence_economy.budget_reservations WHERE tenant_id = p_tenant AND state = 'held';
  IF p_amount > available THEN RAISE EXCEPTION 'Reservation denied'; END IF;
  INSERT INTO intelligence_economy.budget_reservations(tenant_id,reservation_id,amount_micros)
    VALUES(p_tenant,p_id,p_amount);
END;
$$;
REVOKE ALL ON FUNCTION intelligence_economy.reserve_budget(text,text,bigint) FROM PUBLIC;
