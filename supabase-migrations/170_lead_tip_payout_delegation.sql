-- Restore explicit shopwide tip-payout delegation to leads, without manager rights.
BEGIN;
ALTER TABLE public.tenant_role_settings ADD COLUMN IF NOT EXISTS manage_tip_payouts boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION supervisor_can(t uuid, capability text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_profiles u
    JOIN tenant_role_settings s ON s.tenant_id=t AND s.role='lead'
    JOIN tenants loc ON loc.id=t AND loc.is_active
    WHERE u.id=auth.uid() AND u.is_active AND scoped_staff_role(t)='lead'
      AND can_access_tenant(t)
      AND CASE capability
        WHEN 'view_team_attendance' THEN s.view_team_attendance AND 'calendar-workforce'=ANY(get_tenant_enabled_modules(t))
        WHEN 'view_team_time_off' THEN s.view_team_time_off AND 'calendar-workforce'=ANY(get_tenant_enabled_modules(t))
        WHEN 'edit_team_schedule' THEN s.edit_team_schedule AND 'calendar-workforce'=ANY(get_tenant_enabled_modules(t))
        WHEN 'submit_cash_deposits' THEN s.submit_cash_deposits AND 'cash-deposit'=ANY(get_tenant_enabled_modules(t))
        WHEN 'manage_tasks' THEN s.manage_tasks AND 'admin-tasks'=ANY(get_tenant_enabled_modules(t))
        WHEN 'manage_orders' THEN s.manage_orders AND 'bulk-ordering'=ANY(get_tenant_enabled_modules(t))
        WHEN 'manage_tip_payouts' THEN s.manage_tip_payouts AND 'tip-payout'=ANY(get_tenant_enabled_modules(t))
        WHEN 'publish_operational_documents' THEN s.publish_operational_documents AND 'document-library'=ANY(get_tenant_enabled_modules(t))
        ELSE false END
  )
$$;

-- Keep the existing financial-data boundary for all other supervisors.
DO $$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['tip_weekly_data','tip_employee_hours','tip_employees','special_events','special_event_hours'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS supervisor_management_boundary ON public.%I',tbl);
    EXECUTE format('CREATE POLICY supervisor_management_boundary ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (active_management_user(tenant_id) OR supervisor_can(tenant_id, ''manage_tip_payouts'')) WITH CHECK (active_management_user(tenant_id) OR supervisor_can(tenant_id, ''manage_tip_payouts''))',tbl);
  END LOOP;
END $$;

-- Removing a mistaken hours entry, moving a week, and removing an event are
-- existing parts of the payout workflow; the older policies were manager-only.
DO $$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['tip_weekly_data','tip_employee_hours','special_events','special_event_hours'] LOOP
    EXECUTE format('CREATE POLICY delegated_tip_delete ON public.%I FOR DELETE TO authenticated USING (supervisor_can(tenant_id, ''manage_tip_payouts''))',tbl);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Managers read tip payout approvals" ON public.tip_payout_approvals;
CREATE POLICY "Managers read tip payout approvals" ON public.tip_payout_approvals FOR SELECT TO authenticated
 USING (can_access_tenant(tenant_id) AND (has_role_or_higher('manager') OR supervisor_can(tenant_id,'manage_tip_payouts')));
DROP POLICY IF EXISTS "Managers read tip approval history" ON public.tip_payout_approval_history;
CREATE POLICY "Managers read tip approval history" ON public.tip_payout_approval_history FOR SELECT TO authenticated
 USING (can_access_tenant(tenant_id) AND (has_role_or_higher('manager') OR supervisor_can(tenant_id,'manage_tip_payouts')));
DROP POLICY IF EXISTS "Managers read special event approvals" ON public.special_event_payout_approvals;
CREATE POLICY "Managers read special event approvals" ON public.special_event_payout_approvals FOR SELECT TO authenticated
 USING (can_access_tenant(tenant_id) AND (has_role_or_higher('manager') OR supervisor_can(tenant_id,'manage_tip_payouts')));

-- Existing Coffee on Broad leads already operate the tip payout workflow.
UPDATE public.tenant_role_settings SET manage_tip_payouts=true, updated_at=now()
 WHERE tenant_id=(SELECT id FROM public.tenants WHERE name='Coffee on Broad' AND parent_tenant_id IS NULL LIMIT 1) AND role='lead';
COMMIT;
