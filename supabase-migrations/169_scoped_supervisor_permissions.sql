-- Migration 169: Scoped supervisor permissions and shift-duty RPCs.
-- Prerequisites: 079 role settings, 135 admin-only tasks, 143 audit logs,
-- 154 tip publication, 159 module entitlements, 168 PTO lifecycle.
BEGIN;

ALTER TABLE tenant_role_settings
  ADD COLUMN IF NOT EXISTS view_team_attendance boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS view_team_time_off boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS submit_cash_deposits boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS publish_operational_documents boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edit_team_schedule boolean NOT NULL DEFAULT false;

-- Resolve the role at the location, not the potentially more privileged
-- role at the user's home location.
CREATE OR REPLACE FUNCTION scoped_staff_role(t uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT CASE WHEN u.tenant_id=t THEN u.role::text
   WHEN a.role IS NOT NULL THEN a.role::text
   WHEN u.role='owner' AND loc.parent_tenant_id=u.tenant_id THEN 'owner'
   ELSE NULL END
 FROM user_profiles u JOIN tenants loc ON loc.id=t AND loc.is_active
 LEFT JOIN user_tenant_assignments a ON a.user_id=u.id AND a.tenant_id=t AND a.is_active
 WHERE u.id=auth.uid() AND u.is_active LIMIT 1
$$;
REVOKE ALL ON FUNCTION scoped_staff_role(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION scoped_staff_role(uuid) TO authenticated;

-- No tenant receives a new capability automatically. This helper deliberately
-- checks the actual signed-in profile, active location, role setting AND
-- subscription entitlement; the client never supplies an actor or role.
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
        WHEN 'publish_operational_documents' THEN s.publish_operational_documents AND 'document-library'=ANY(get_tenant_enabled_modules(t))
        ELSE false END
  )
$$;
REVOKE ALL ON FUNCTION supervisor_can(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION supervisor_can(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION active_management_user(t uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
 SELECT coalesce(scoped_staff_role(t) IN ('owner','manager'),false)
   OR EXISTS (SELECT 1 FROM platform_admins WHERE id=auth.uid() AND is_active)
$$;
REVOKE ALL ON FUNCTION active_management_user(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION active_management_user(uuid) TO authenticated;

CREATE POLICY supervisor_role_setting_update ON tenant_role_settings AS RESTRICTIVE FOR UPDATE TO authenticated
USING (scoped_staff_role(tenant_id)='owner' OR EXISTS(SELECT 1 FROM platform_admins WHERE id=auth.uid() AND is_active))
WITH CHECK (scoped_staff_role(tenant_id)='owner' OR EXISTS(SELECT 1 FROM platform_admins WHERE id=auth.uid() AND is_active));

-- Restrictive policies AND with every existing permissive policy (including
-- old policies left behind by earlier migrations). Keep the original tenant
-- filters and manager/platform permissions. Service-role integrations retain
-- their existing bypass. Financial duties use a separate narrow RPC.
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'cash_activity','tip_weekly_data','tip_employee_hours','tip_employees',
    'special_events','special_event_hours',
    'budget_chart_of_accounts','budget_fiscal_years','budget_line_items','budget_import_logs',
    'budget_forecast_scenarios','budget_forecast_line_items','budget_forecast_drivers','budget_seasonal_patterns',
    'ingredients','recipes','recipe_ingredients','ingredient_categories','product_categories',
    'base_templates','base_template_ingredients','overhead_settings','overhead_items',
    'drink_sizes','recipe_size_pricing','recipe_size_bases','recipe_vendors',
    'admin_tasks','admin_task_categories','admin_task_comments','admin_task_history'
  ] LOOP
    -- Some legacy optional tables may not have been installed.
    IF to_regclass('public.'||tbl) IS NOT NULL AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=tbl AND column_name='tenant_id') THEN
      EXECUTE format('CREATE POLICY supervisor_management_boundary ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (active_management_user(tenant_id)) WITH CHECK (active_management_user(tenant_id))',tbl);
    END IF;
  END LOOP;
END $$;

-- Non-financial roster projection keeps legacy/unlinked staff identities
-- available to scheduling without exposing the tip roster or kiosk secrets.
CREATE OR REPLACE VIEW staff_tip_roster AS
SELECT id,tenant_id,name,is_active,schedule_color,user_profile_id
FROM tip_employees
WHERE can_read_tenant_data(tenant_id)
  AND EXISTS (SELECT 1 FROM user_profiles u WHERE u.id=auth.uid() AND u.is_active);
REVOKE ALL ON staff_tip_roster FROM PUBLIC,anon,authenticated;
GRANT SELECT ON staff_tip_roster TO authenticated;

-- Staff can see only their own time-off reasons. Leads with delegated review
-- may query dates/status through the limited RPC below, not PTO balances/notes.
CREATE POLICY supervisor_leave_boundary ON time_off_requests AS RESTRICTIVE
FOR SELECT TO authenticated USING (employee_id=auth.uid() OR active_management_user(tenant_id));

-- Migration 168 consolidated approvals into this SECURITY DEFINER RPC.
-- Preserve the original cancellation and PTO accounting semantics; delegated
-- supervisor leave review is read-only.
CREATE OR REPLACE FUNCTION review_time_off(rid uuid,new_status text,notes text DEFAULT NULL)
RETURNS time_off_requests LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r time_off_requests;
BEGIN
 SELECT * INTO r FROM time_off_requests WHERE id=rid;
 IF NOT FOUND OR NOT pto_member(r.tenant_id,auth.uid()) THEN RAISE EXCEPTION 'Request unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pto:'||r.tenant_id::text,0));
 SELECT * INTO r FROM time_off_requests WHERE id=rid FOR UPDATE;
 IF new_status='cancelled' THEN
   IF r.status NOT IN ('pending','approved') OR (r.employee_id<>auth.uid() AND NOT active_management_user(r.tenant_id))
      OR (r.status='approved' AND NOT active_management_user(r.tenant_id)) THEN RAISE EXCEPTION 'Cannot cancel request'; END IF;
 ELSIF new_status IN ('approved','denied') THEN
   IF r.status<>'pending' OR r.employee_id=auth.uid() OR NOT active_management_user(r.tenant_id) THEN RAISE EXCEPTION 'Approver required'; END IF;
 ELSE RAISE EXCEPTION 'Invalid status'; END IF;
 UPDATE time_off_requests SET status=new_status::time_off_status,reviewed_by=auth.uid(),reviewed_at=now(),review_notes=notes,updated_at=now()
 WHERE id=rid RETURNING * INTO r;
 IF r.policy_id IS NOT NULL THEN
   PERFORM pto_refresh(r.tenant_id);
   IF new_status='approved' AND EXISTS(SELECT 1 FROM time_off_balances WHERE policy_id=r.policy_id AND employee_id=r.employee_id AND balance_hours-used_hours-pending_hours<0)
   THEN RAISE EXCEPTION 'Insufficient PTO hours'; END IF;
 END IF;
 RETURN r;
END $$;

-- Preserve employee acceptance/decline policy while limiting lead schedule
-- editing. Old permissive shift INSERT/UPDATE policies must not override it.
CREATE POLICY supervisor_shift_insert ON shifts AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (active_management_user(tenant_id) OR supervisor_can(tenant_id,'edit_team_schedule'));
CREATE POLICY supervisor_shift_update ON shifts AS RESTRICTIVE FOR UPDATE TO authenticated
USING (active_management_user(tenant_id) OR supervisor_can(tenant_id,'edit_team_schedule') OR employee_id=auth.uid())
WITH CHECK (active_management_user(tenant_id) OR supervisor_can(tenant_id,'edit_team_schedule') OR employee_id=auth.uid());

-- Non-managers may only accept/decline their assigned shift, not change its
-- roster, dates or times. Compare whole rows excluding acceptance metadata.
CREATE OR REPLACE FUNCTION guard_self_shift_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT active_management_user(OLD.tenant_id) AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'Cannot transfer shift to another location'; END IF;
 IF auth.uid() IS NOT NULL AND NOT active_management_user(OLD.tenant_id) AND NOT supervisor_can(OLD.tenant_id,'edit_team_schedule') THEN
   IF OLD.employee_id IS DISTINCT FROM auth.uid()
      OR OLD.status <> 'published' OR NEW.acceptance IS NULL
      OR (to_jsonb(NEW) - ARRAY['acceptance','updated_at','accepted_at','decline_reason'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['acceptance','updated_at','accepted_at','decline_reason'])
   THEN RAISE EXCEPTION 'Only shift response may be changed'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_self_shift_update BEFORE UPDATE ON shifts
FOR EACH ROW EXECUTE FUNCTION guard_self_shift_update();

CREATE OR REPLACE FUNCTION guard_supervisor_shift_assignee()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT active_management_user(NEW.tenant_id) AND supervisor_can(NEW.tenant_id,'edit_team_schedule')
 AND NEW.employee_id IS NOT NULL AND NOT pto_member(NEW.tenant_id,NEW.employee_id)
 THEN RAISE EXCEPTION 'Employee is not active at this location'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_supervisor_shift_assignee BEFORE INSERT OR UPDATE ON shifts
FOR EACH ROW EXECUTE FUNCTION guard_supervisor_shift_assignee();

-- Safe team views: never return notes, reasons, pay, payroll or edit IDs.
CREATE OR REPLACE FUNCTION supervisor_attendance(t uuid)
RETURNS TABLE(employee_name text,clock_in timestamptz,clock_out timestamptz,worked_minutes numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT supervisor_can(t,'view_team_attendance') THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 RETURN QUERY
 SELECT coalesce(u.full_name,te.name,'Team member'),e.clock_in,e.clock_out,
   greatest(0,round(extract(epoch FROM (coalesce(e.clock_out,now())-e.clock_in))/60 -
     coalesce((SELECT sum(extract(epoch FROM (coalesce(b.break_end,now())-b.break_start))/60)
       FROM time_clock_breaks b WHERE b.time_clock_entry_id=e.id AND b.tenant_id=t),0)))
 FROM time_clock_entries e
 LEFT JOIN user_profiles u ON u.id=e.employee_id
 LEFT JOIN tip_employees te ON te.id=e.tip_employee_id AND te.tenant_id=t
 WHERE e.tenant_id=t AND (e.clock_out IS NULL OR e.clock_in>=now()-interval '48 hours')
 ORDER BY e.clock_in DESC LIMIT 250;
END $$;

CREATE OR REPLACE FUNCTION supervisor_time_off(t uuid)
RETURNS TABLE(employee_name text,start_date date,end_date date,status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT supervisor_can(t,'view_team_time_off') THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT coalesce(u.full_name,'Team member'),r.start_date,r.end_date,r.status::text
 FROM time_off_requests r JOIN user_profiles u ON u.id=r.employee_id
 WHERE r.tenant_id=t AND r.status IN ('pending','approved') AND r.end_date>=current_date
 ORDER BY r.start_date LIMIT 250;
END $$;

-- Submission is a new daily ledger entry, never an upsert. The submitter
-- receives only a receipt ID, not a row, and cannot read/update/delete it.
ALTER TABLE cash_activity ADD COLUMN IF NOT EXISTS submitted_by uuid REFERENCES user_profiles(id) ON DELETE SET NULL;
CREATE OR REPLACE FUNCTION supervisor_submit_deposit(t uuid, entry jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE saved_id uuid; d date; field text; val numeric; transaction_total integer;
BEGIN
 IF NOT supervisor_can(t,'submit_cash_deposits') THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(entry) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid entry'; END IF;
 d := (entry->>'drawer_date')::date;
 IF d IS NULL OR d>current_date+1 OR d<current_date-7 THEN RAISE EXCEPTION 'Enter a date within the last seven days'; END IF;
 FOREACH field IN ARRAY ARRAY['gross_revenue','starting_drawer','cash_sales','actual_deposit','tip_pool','owner_tips','pay_in','pay_out','cash_refund'] LOOP
   IF jsonb_typeof(entry->field) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Missing or invalid amount'; END IF;
   val := (entry->>field)::numeric;
   IF val<0 OR val>99999999.99 OR val<>round(val,2) THEN RAISE EXCEPTION 'Invalid amount'; END IF;
 END LOOP;
 transaction_total := (entry->>'transaction_count')::integer;
 IF transaction_total IS NULL OR transaction_total<0 OR transaction_total>1000000 OR length(coalesce(entry->>'notes',''))>2000 THEN RAISE EXCEPTION 'Invalid entry details'; END IF;
 INSERT INTO cash_activity(tenant_id,drawer_date,gross_revenue,starting_drawer,cash_sales,actual_deposit,tip_pool,owner_tips,pay_in,pay_out,cash_refund,transaction_count,notes,submitted_by)
 VALUES(t,d,(entry->>'gross_revenue')::numeric,(entry->>'starting_drawer')::numeric,(entry->>'cash_sales')::numeric,(entry->>'actual_deposit')::numeric,
 (entry->>'tip_pool')::numeric,(entry->>'owner_tips')::numeric,(entry->>'pay_in')::numeric,(entry->>'pay_out')::numeric,(entry->>'cash_refund')::numeric,transaction_total,nullif(entry->>'notes',''),auth.uid())
 RETURNING id INTO saved_id;
 INSERT INTO audit_logs(tenant_id,actor_id,action,resource_type,resource_id,new_value)
 VALUES(t,auth.uid(),'cash_deposit.submitted','cash_activity',saved_id,jsonb_build_object('drawer_date',d));
 RETURN saved_id;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'An entry has already been recorded for that date. Ask a manager to review it.';
END $$;

-- Tasks: explicit safe projection, no financial cost/attachments/admin-only
-- task data. Employees see only assignments to themselves. Leads with the
-- delegation can see operational assigned tasks and assign to active staff.
CREATE OR REPLACE FUNCTION staff_tasks(t uuid)
RETURNS TABLE(id uuid,title text,description text,assigned_to uuid,assignee_name text,status text,due_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM user_profiles p WHERE p.id=auth.uid() AND p.is_active)
    OR NOT can_access_tenant(t) OR NOT 'admin-tasks'=ANY(get_tenant_enabled_modules(t))
 THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT a.id,a.title,a.description,a.assigned_to,u.full_name,a.status::text,a.due_date
 FROM admin_tasks a LEFT JOIN user_profiles u ON u.id=a.assigned_to
 WHERE a.tenant_id=t AND NOT a.is_admin_only AND a.assigned_to IS NOT NULL
   AND (a.assigned_to=auth.uid() OR supervisor_can(t,'manage_tasks'))
   AND a.status IN ('pending','in_progress','completed')
 ORDER BY a.due_date NULLS LAST,a.created_at DESC LIMIT 300;
END $$;

CREATE OR REPLACE FUNCTION staff_assign_task(t uuid,task_title text,task_description text,assignee uuid,due date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE saved uuid;
BEGIN
 IF NOT supervisor_can(t,'manage_tasks') THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 IF length(trim(coalesce(task_title,''))) NOT BETWEEN 1 AND 200 OR length(coalesce(task_description,''))>2000
   OR NOT pto_member(t,assignee) THEN RAISE EXCEPTION 'Invalid task or assignee'; END IF;
 INSERT INTO admin_tasks(tenant_id,title,description,assigned_to,created_by,due_date,is_admin_only)
 VALUES(t,trim(task_title),nullif(trim(task_description),''),assignee,auth.uid(),due,false) RETURNING id INTO saved;
 INSERT INTO audit_logs(tenant_id,actor_id,action,resource_type,resource_id,new_value)
 VALUES(t,auth.uid(),'task.assigned','admin_tasks',saved,jsonb_build_object('assigned_to',assignee));
 RETURN saved;
END $$;

CREATE OR REPLACE FUNCTION staff_complete_task(t uuid,task_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE saved admin_tasks; next_due date;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM user_profiles p WHERE p.id=auth.uid() AND p.is_active)
    OR NOT can_access_tenant(t) OR NOT 'admin-tasks'=ANY(get_tenant_enabled_modules(t))
 THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE='42501'; END IF;
 UPDATE admin_tasks SET status='completed',completed_at=now(),completed_by=auth.uid(),updated_at=now()
 WHERE id=task_id AND tenant_id=t AND NOT is_admin_only AND assigned_to IS NOT NULL
 AND (assigned_to=auth.uid() OR supervisor_can(t,'manage_tasks')) AND status IN ('pending','in_progress')
 RETURNING * INTO saved;
 IF saved.id IS NULL THEN RAISE EXCEPTION 'Task unavailable'; END IF;
 IF saved.recurrence <> 'none' AND saved.due_date IS NOT NULL THEN
   next_due := (saved.due_date + CASE saved.recurrence::text
     WHEN 'daily' THEN interval '1 day' WHEN 'weekly' THEN interval '1 week'
     WHEN 'monthly' THEN interval '1 month' WHEN 'quarterly' THEN interval '3 months'
     WHEN 'yearly' THEN interval '1 year' END)::date;
   IF next_due IS NOT NULL THEN
     INSERT INTO admin_tasks(tenant_id,title,description,category_id,assigned_to,priority,due_date,recurrence,parent_task_id,created_by,is_admin_only)
     VALUES(t,saved.title,saved.description,saved.category_id,saved.assigned_to,saved.priority,next_due,saved.recurrence,saved.id,saved.created_by,false);
   END IF;
 END IF;
 INSERT INTO audit_logs(tenant_id,actor_id,action,resource_type,resource_id)
 VALUES(t,auth.uid(),'task.completed','admin_tasks',saved.id);
END $$;

-- Restrict routine order submission to opted-in supervisors; do not allow
-- product/vendor price changes or deleting submitted orders.
CREATE POLICY supervisor_order_read ON coffee_order_history AS RESTRICTIVE FOR SELECT TO authenticated
USING (active_management_user(tenant_id) OR supervisor_can(tenant_id,'manage_orders'));
CREATE POLICY supervisor_order_insert ON coffee_order_history AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (active_management_user(tenant_id) OR supervisor_can(tenant_id,'manage_orders'));
CREATE POLICY supervisor_order_update ON coffee_order_history AS RESTRICTIVE FOR UPDATE TO authenticated
USING (active_management_user(tenant_id) OR supervisor_can(tenant_id,'manage_orders'))
WITH CHECK (active_management_user(tenant_id) OR supervisor_can(tenant_id,'manage_orders'));
CREATE OR REPLACE FUNCTION guard_supervisor_order_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF auth.uid() IS NOT NULL AND NOT active_management_user(OLD.tenant_id) AND
    ((to_jsonb(NEW)-'received_at') IS DISTINCT FROM (to_jsonb(OLD)-'received_at')
     OR NOT OLD.sent_to_vendor OR OLD.received_at IS NOT NULL OR NEW.received_at IS NULL)
 THEN RAISE EXCEPTION 'Only receipt of a sent order may be recorded'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_supervisor_order_update BEFORE UPDATE ON coffee_order_history
FOR EACH ROW EXECUTE FUNCTION guard_supervisor_order_update();
CREATE POLICY supervisor_order_delete ON coffee_order_history AS RESTRICTIVE FOR DELETE TO authenticated
USING (active_management_user(tenant_id));
DO $$ DECLARE tbl text; BEGIN
 FOREACH tbl IN ARRAY ARRAY['tenant_coffee_vendors','tenant_coffee_products','coffee_product_prices'] LOOP
  IF to_regclass('public.'||tbl) IS NOT NULL THEN
   EXECUTE format('CREATE POLICY supervisor_catalog_read ON %I AS RESTRICTIVE FOR SELECT TO authenticated USING (active_management_user(tenant_id) OR supervisor_can(tenant_id,''manage_orders''))',tbl);
   EXECUTE format('CREATE POLICY supervisor_catalog_insert ON %I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (active_management_user(tenant_id))',tbl);
   EXECUTE format('CREATE POLICY supervisor_catalog_update ON %I AS RESTRICTIVE FOR UPDATE TO authenticated USING (active_management_user(tenant_id)) WITH CHECK (active_management_user(tenant_id))',tbl);
   EXECUTE format('CREATE POLICY supervisor_catalog_delete ON %I AS RESTRICTIVE FOR DELETE TO authenticated USING (active_management_user(tenant_id))',tbl);
  END IF;
 END LOOP;
END $$;

-- Supervisors may publish and maintain their own staff-facing documents, not
-- change manager/owner documents or delete existing records.
CREATE POLICY supervisor_document_insert ON documents AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (active_management_user(tenant_id) OR (supervisor_can(tenant_id,'publish_operational_documents')
 AND uploaded_by=auth.uid() AND min_role_required IN ('employee','lead')));
CREATE POLICY supervisor_document_update ON documents AS RESTRICTIVE FOR UPDATE TO authenticated
USING (active_management_user(tenant_id) OR (supervisor_can(tenant_id,'publish_operational_documents') AND uploaded_by=auth.uid() AND min_role_required IN ('employee','lead')))
WITH CHECK (active_management_user(tenant_id) OR (supervisor_can(tenant_id,'publish_operational_documents') AND uploaded_by=auth.uid() AND min_role_required IN ('employee','lead')));
CREATE POLICY supervisor_document_delete ON documents AS RESTRICTIVE FOR DELETE TO authenticated USING (active_management_user(tenant_id));

-- Explicit grants only; never leave SECURITY DEFINER RPCs executable by anon.
REVOKE ALL ON FUNCTION supervisor_attendance(uuid),supervisor_time_off(uuid),supervisor_submit_deposit(uuid,jsonb),
 staff_tasks(uuid),staff_assign_task(uuid,text,text,uuid,date),staff_complete_task(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION supervisor_attendance(uuid),supervisor_time_off(uuid),supervisor_submit_deposit(uuid,jsonb),
 staff_tasks(uuid),staff_assign_task(uuid,text,text,uuid,date),staff_complete_task(uuid,uuid) TO authenticated;

COMMIT;
