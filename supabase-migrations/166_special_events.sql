-- Migration 166: Special event tip pools
-- A separate, one-off tip pool tied to a specific special event (e.g. a
-- holiday market or festival pop-up), split only among the employees who
-- worked that event, by hours worked at the event (entered manually).
-- Independent of the regular weekly tip pool: shop policy is that staff who
-- don't work a special event get none of its tips, which the weekly
-- all-active-staff pool has no way to enforce.
BEGIN;

CREATE TABLE IF NOT EXISTS public.special_events (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  event_date DATE NOT NULL,
  start_time TIME,
  end_time TIME,
  cash_tips DECIMAL(10,2) NOT NULL DEFAULT 0,
  cc_tips DECIMAL(10,2) NOT NULL DEFAULT 0,
  created_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_special_events_tenant ON public.special_events(tenant_id);
CREATE INDEX IF NOT EXISTS idx_special_events_date ON public.special_events(event_date);

-- Hours each employee worked at a given event. The mere existence of a row
-- here is the authoritative "they worked it" signal that drives both the
-- payout split and the policy that non-workers get nothing -- unlike the
-- weekly flow, this is deliberately NOT filtered by tip_employees.is_active
-- or tip_eligible at calculate/approve time, since a manager enters hours
-- only for whoever actually worked the event (see server/routes/specialEvents.ts).
CREATE TABLE IF NOT EXISTS public.special_event_hours (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES public.special_events(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.tip_employees(id) ON DELETE CASCADE,
  hours DECIMAL(6,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(event_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_special_event_hours_tenant ON public.special_event_hours(tenant_id);
CREATE INDEX IF NOT EXISTS idx_special_event_hours_event ON public.special_event_hours(event_id);

-- Server-validated approval record, mirroring tip_payout_approvals (141/154):
-- the server re-fetches cash_tips/cc_tips/hours from the DB and recomputes
-- before writing this, rather than trusting client-submitted numbers.
CREATE TABLE IF NOT EXISTS public.special_event_payout_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_id UUID NOT NULL UNIQUE REFERENCES public.special_events(id) ON DELETE CASCADE,
  cash_tips DECIMAL(10,2) NOT NULL,
  cc_tips DECIMAL(10,2) NOT NULL,
  cc_fee_rate DECIMAL(5,4) NOT NULL DEFAULT 0.0350,
  total_pool DECIMAL(10,2) NOT NULL,
  total_hours DECIMAL(8,2) NOT NULL,
  hourly_rate DECIMAL(10,4) NOT NULL,
  employee_payouts JSONB NOT NULL DEFAULT '[]'::jsonb,
  calculated_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_special_event_approval_status CHECK (status IN ('pending', 'approved', 'rejected')),
  CONSTRAINT chk_special_event_positive_pool CHECK (total_pool >= 0)
);
CREATE INDEX IF NOT EXISTS idx_special_event_approvals_tenant ON public.special_event_payout_approvals(tenant_id);
CREATE INDEX IF NOT EXISTS idx_special_event_approvals_status ON public.special_event_payout_approvals(status);

CREATE TABLE IF NOT EXISTS public.special_event_approval_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_id UUID NOT NULL REFERENCES public.special_event_payout_approvals(id) ON DELETE RESTRICT,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  event_id UUID NOT NULL,
  previous_record JSONB NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_special_event_approval_history_lookup
  ON public.special_event_approval_history (tenant_id, event_id, changed_at DESC);

ALTER TABLE public.special_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.special_event_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.special_event_payout_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.special_event_approval_history ENABLE ROW LEVEL SECURITY;

-- special_events: lead+ can manage, same as tip_employees/tip_weekly_data
CREATE POLICY "Users can view own tenant special_events" ON public.special_events
  FOR SELECT USING (can_read_tenant_data(tenant_id));
CREATE POLICY "Leads can insert special_events" ON public.special_events
  FOR INSERT WITH CHECK (can_access_tenant(tenant_id) AND has_role_or_higher('lead'));
CREATE POLICY "Leads can update special_events" ON public.special_events
  FOR UPDATE USING (can_access_tenant(tenant_id) AND has_role_or_higher('lead'))
  WITH CHECK (can_access_tenant(tenant_id) AND has_role_or_higher('lead'));
CREATE POLICY "Managers can delete special_events" ON public.special_events
  FOR DELETE USING (can_access_tenant(tenant_id) AND has_role_or_higher('manager'));

-- special_event_hours: lead+ can manage
CREATE POLICY "Users can view own tenant special_event_hours" ON public.special_event_hours
  FOR SELECT USING (can_read_tenant_data(tenant_id));
CREATE POLICY "Leads can insert special_event_hours" ON public.special_event_hours
  FOR INSERT WITH CHECK (can_access_tenant(tenant_id) AND has_role_or_higher('lead'));
CREATE POLICY "Leads can update special_event_hours" ON public.special_event_hours
  FOR UPDATE USING (can_access_tenant(tenant_id) AND has_role_or_higher('lead'))
  WITH CHECK (can_access_tenant(tenant_id) AND has_role_or_higher('lead'));
CREATE POLICY "Managers can delete special_event_hours" ON public.special_event_hours
  FOR DELETE USING (can_access_tenant(tenant_id) AND has_role_or_higher('manager'));

-- special_event_payout_approvals: server (service role, bypasses RLS) is the
-- only writer, same as tip_payout_approvals since 154 -- managers can only read.
CREATE POLICY "Managers read special event approvals" ON public.special_event_payout_approvals
  FOR SELECT TO authenticated USING (can_access_tenant(tenant_id) AND has_role_or_higher('manager'));
GRANT SELECT ON public.special_event_payout_approvals TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.special_event_payout_approvals FROM PUBLIC, anon, authenticated;

CREATE POLICY "Managers read special event approval history" ON public.special_event_approval_history
  FOR SELECT TO authenticated USING (can_access_tenant(tenant_id) AND has_role_or_higher('manager'));
GRANT SELECT ON public.special_event_approval_history TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.special_event_approval_history FROM PUBLIC, anon, authenticated;

-- Auto-reject a stale approval if its event's tips or hours change afterward,
-- same pattern as invalidate_tip_approval() for the weekly flow.
CREATE OR REPLACE FUNCTION public.record_special_event_approval_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.special_event_approval_history (approval_id, tenant_id, event_id, previous_record)
  VALUES (OLD.id, OLD.tenant_id, OLD.event_id, to_jsonb(OLD));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS record_special_event_approval_revision ON public.special_event_payout_approvals;
CREATE TRIGGER record_special_event_approval_revision BEFORE UPDATE ON public.special_event_payout_approvals
  FOR EACH ROW EXECUTE FUNCTION public.record_special_event_approval_revision();
REVOKE ALL ON FUNCTION public.record_special_event_approval_revision() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.invalidate_special_event_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tenant uuid; v_event uuid;
BEGIN
  -- NEW/OLD only ever carry the columns of the table that fired this
  -- trigger. special_events has no event_id column (just id), so touching
  -- NEW.event_id/OLD.event_id on that branch raises a record-field error
  -- and rolls back every update -- each table's columns must stay confined
  -- to its own branch.
  IF TG_TABLE_NAME = 'special_events' THEN
    v_tenant := COALESCE(NEW.tenant_id, OLD.tenant_id);
    v_event := COALESCE(NEW.id, OLD.id);
    IF TG_OP = 'UPDATE' AND (NEW.cash_tips, NEW.cc_tips) IS NOT DISTINCT FROM (OLD.cash_tips, OLD.cc_tips) THEN
      RETURN NEW;
    END IF;
  ELSE
    v_tenant := COALESCE(NEW.tenant_id, OLD.tenant_id);
    v_event := COALESCE(NEW.event_id, OLD.event_id);
    IF TG_OP = 'UPDATE' AND (NEW.hours, NEW.employee_id) IS NOT DISTINCT FROM (OLD.hours, OLD.employee_id) THEN
      RETURN NEW;
    END IF;
  END IF;
  UPDATE public.special_event_payout_approvals SET status = 'rejected', updated_at = now()
    WHERE tenant_id = v_tenant AND event_id = v_event AND status = 'approved';
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.invalidate_special_event_approval() FROM PUBLIC;
DROP TRIGGER IF EXISTS invalidate_special_event_on_event ON public.special_events;
CREATE TRIGGER invalidate_special_event_on_event AFTER UPDATE ON public.special_events
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_special_event_approval();
DROP TRIGGER IF EXISTS invalidate_special_event_on_hours ON public.special_event_hours;
CREATE TRIGGER invalidate_special_event_on_hours AFTER INSERT OR UPDATE OR DELETE ON public.special_event_hours
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_special_event_approval();

COMMIT;
