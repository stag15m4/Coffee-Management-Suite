-- Migration 170: Enforce the location role on legacy personnel and document policies.
-- Requires 169. Retains personal work records and employee-facing parent documents.
-- Permission to act as a manager at one location must not imply that role elsewhere.
BEGIN;

-- Existing primary-role policies remain as compatibility grants; these restrictive
-- checks prevent a home-location manager from inheriting raw personnel records.
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['time_clock_entries','time_clock_edit_requests',
    'time_clock_missing_requests','time_clock_audit_events','timesheet_approvals',
    'time_off_balances','time_off_accrual_log']
  LOOP
    IF to_regclass('public.'||tbl) IS NOT NULL THEN
      EXECUTE format('CREATE POLICY scoped_personnel_read ON public.%I AS RESTRICTIVE FOR SELECT TO authenticated USING (employee_id=auth.uid() OR public.active_management_user(tenant_id))',tbl);
    END IF;
  END LOOP;
END $$;

CREATE POLICY scoped_clock_update ON time_clock_entries AS RESTRICTIVE FOR UPDATE TO authenticated
USING (active_management_user(tenant_id)) WITH CHECK (active_management_user(tenant_id));
CREATE POLICY scoped_clock_delete ON time_clock_entries AS RESTRICTIVE FOR DELETE TO authenticated
USING (active_management_user(tenant_id));

-- A break is personal only when the associated clock entry belongs to the
-- caller in the same tenant. Retain the existing open-session write constraint.
CREATE POLICY scoped_break_read ON time_clock_breaks AS RESTRICTIVE FOR SELECT TO authenticated
USING (active_management_user(tenant_id) OR EXISTS(
 SELECT 1 FROM time_clock_entries e WHERE e.id=time_clock_breaks.time_clock_entry_id
 AND e.tenant_id=time_clock_breaks.tenant_id AND e.employee_id=auth.uid()));
CREATE POLICY scoped_break_insert ON time_clock_breaks AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (active_management_user(tenant_id) OR EXISTS(
 SELECT 1 FROM time_clock_entries e WHERE e.id=time_clock_breaks.time_clock_entry_id
 AND e.tenant_id=time_clock_breaks.tenant_id AND e.employee_id=auth.uid() AND e.clock_out IS NULL));
CREATE POLICY scoped_break_update ON time_clock_breaks AS RESTRICTIVE FOR UPDATE TO authenticated
USING (active_management_user(tenant_id) OR EXISTS(
 SELECT 1 FROM time_clock_entries e WHERE e.id=time_clock_breaks.time_clock_entry_id
 AND e.tenant_id=time_clock_breaks.tenant_id AND e.employee_id=auth.uid() AND e.clock_out IS NULL))
WITH CHECK (active_management_user(tenant_id) OR EXISTS(
 SELECT 1 FROM time_clock_entries e WHERE e.id=time_clock_breaks.time_clock_entry_id
 AND e.tenant_id=time_clock_breaks.tenant_id AND e.employee_id=auth.uid() AND e.clock_out IS NULL));
CREATE POLICY scoped_break_delete ON time_clock_breaks AS RESTRICTIVE FOR DELETE TO authenticated
USING (active_management_user(tenant_id));

CREATE OR REPLACE FUNCTION pto_manager(t uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT pto_member(t,auth.uid()) AND coalesce(scoped_staff_role(t) IN ('owner','manager'),false)
$$;
CREATE POLICY scoped_pto_balance_insert ON time_off_balances AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (active_management_user(tenant_id));
CREATE POLICY scoped_pto_balance_update ON time_off_balances AS RESTRICTIVE FOR UPDATE TO authenticated
USING (active_management_user(tenant_id)) WITH CHECK (active_management_user(tenant_id));
CREATE POLICY scoped_pto_balance_delete ON time_off_balances AS RESTRICTIVE FOR DELETE TO authenticated
USING (active_management_user(tenant_id));
CREATE POLICY scoped_pto_accrual_insert ON time_off_accrual_log AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (active_management_user(tenant_id));
CREATE POLICY scoped_audit_read ON audit_logs AS RESTRICTIVE FOR SELECT TO authenticated
USING (active_management_user(tenant_id));

-- The compensation projection is deliberately a definer view with an explicit
-- per-row scope check because the sensitive base columns are not publicly granted.
CREATE OR REPLACE VIEW user_pay_rates AS
SELECT id,tenant_id,hourly_rate,annual_salary,pay_frequency FROM user_profiles
WHERE can_access_tenant(tenant_id) AND (id=auth.uid() OR active_management_user(tenant_id));
REVOKE ALL ON user_pay_rates FROM PUBLIC,anon;
GRANT SELECT ON user_pay_rates TO authenticated;

-- Protect role-settings creation/deletion as well as modification.
CREATE POLICY scoped_role_setting_insert ON tenant_role_settings AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (scoped_staff_role(tenant_id)='owner' OR EXISTS(SELECT 1 FROM platform_admins WHERE id=auth.uid() AND is_active));
CREATE POLICY scoped_role_setting_delete ON tenant_role_settings AS RESTRICTIVE FOR DELETE TO authenticated
USING (scoped_staff_role(tenant_id)='owner' OR EXISTS(SELECT 1 FROM platform_admins WHERE id=auth.uid() AND is_active));

-- Explicit permissive policies for a Lead at the assigned location, even when
-- their home profile is an employee. The 169 restrictive policies still apply.
CREATE POLICY scoped_shift_lead_insert ON shifts FOR INSERT TO authenticated
WITH CHECK (supervisor_can(tenant_id,'edit_team_schedule'));
CREATE POLICY scoped_shift_lead_update ON shifts FOR UPDATE TO authenticated
USING (supervisor_can(tenant_id,'edit_team_schedule')) WITH CHECK (supervisor_can(tenant_id,'edit_team_schedule'));
CREATE POLICY scoped_shift_delete ON shifts AS RESTRICTIVE FOR DELETE TO authenticated
USING (active_management_user(tenant_id));

CREATE OR REPLACE FUNCTION guard_supervisor_shift_assignee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT active_management_user(NEW.tenant_id) AND supervisor_can(NEW.tenant_id,'edit_team_schedule') THEN
   IF NEW.employee_id IS NOT NULL AND NOT pto_member(NEW.tenant_id,NEW.employee_id) THEN
     RAISE EXCEPTION 'Employee is not active at this location';
   END IF;
   IF NEW.tip_employee_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM tip_employees te WHERE te.id=NEW.tip_employee_id AND te.tenant_id=NEW.tenant_id AND te.is_active) THEN
     RAISE EXCEPTION 'Roster member is not active at this location';
   END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE POLICY scoped_order_lead_insert ON coffee_order_history FOR INSERT TO authenticated
WITH CHECK (supervisor_can(tenant_id,'manage_orders'));
CREATE POLICY scoped_order_lead_update ON coffee_order_history FOR UPDATE TO authenticated
USING (supervisor_can(tenant_id,'manage_orders')) WITH CHECK (supervisor_can(tenant_id,'manage_orders'));

-- Preserve employee-facing parent-library documents but never carry a home
-- management role into a location where the user has a lower assignment.
CREATE OR REPLACE FUNCTION scoped_document_read(t uuid, required_role user_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.platform_admins WHERE id=auth.uid() AND is_active)
 OR (EXISTS(SELECT 1 FROM public.user_profiles WHERE id=auth.uid() AND is_active)
   AND public.can_read_tenant_data(t)
   AND CASE required_role
     WHEN 'employee' THEN true
     WHEN 'lead' THEN coalesce(public.scoped_staff_role(t) IN ('lead','manager','owner'),false)
     WHEN 'manager' THEN coalesce(public.scoped_staff_role(t) IN ('manager','owner'),false)
     WHEN 'owner' THEN coalesce(public.scoped_staff_role(t)='owner',false)
     ELSE false END)
$$;
REVOKE ALL ON FUNCTION scoped_document_read(uuid,user_role) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION scoped_document_read(uuid,user_role) TO authenticated;
CREATE POLICY scoped_document_read_boundary ON documents AS RESTRICTIVE FOR SELECT TO authenticated
USING (scoped_document_read(tenant_id,min_role_required));
CREATE POLICY scoped_document_read_grant ON documents FOR SELECT TO authenticated
USING (scoped_document_read(tenant_id,min_role_required));
CREATE POLICY scoped_document_lead_insert ON documents FOR INSERT TO authenticated
WITH CHECK (supervisor_can(tenant_id,'publish_operational_documents') AND uploaded_by=auth.uid() AND min_role_required IN ('employee','lead'));
CREATE POLICY scoped_document_lead_update ON documents FOR UPDATE TO authenticated
USING (supervisor_can(tenant_id,'publish_operational_documents') AND uploaded_by=auth.uid() AND min_role_required IN ('employee','lead'))
WITH CHECK (supervisor_can(tenant_id,'publish_operational_documents') AND uploaded_by=auth.uid() AND min_role_required IN ('employee','lead'));

COMMIT;

