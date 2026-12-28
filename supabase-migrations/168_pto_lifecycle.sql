-- Migration 168: Transactional PTO hours, eligibility and leave reservations
-- Requires 071, 094, 127, 131, 152 and 167. No existing policy is activated.
BEGIN;
ALTER TABLE time_off_policies ADD COLUMN eligible_employee_ids uuid[] NOT NULL DEFAULT '{}', ADD COLUMN accrual_source text NOT NULL DEFAULT 'cms' CHECK (accrual_source IN ('cms','connecteam')), ADD COLUMN effective_date date NOT NULL DEFAULT current_date;
ALTER TABLE time_off_policies ALTER COLUMN is_active SET DEFAULT false;
ALTER TABLE time_off_requests ADD COLUMN policy_id uuid REFERENCES time_off_policies(id) ON DELETE RESTRICT, ADD COLUMN requested_hours numeric(8,2) NOT NULL DEFAULT 0 CHECK (requested_hours >= 0);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM time_off_balances) THEN RAISE EXCEPTION 'Existing PTO balances need opening-balance migration'; END IF; END $$;
CREATE TABLE pto_earnings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id), employee_id uuid NOT NULL REFERENCES user_profiles(id), policy_id uuid NOT NULL REFERENCES time_off_policies(id) ON DELETE RESTRICT, source text NOT NULL CHECK (source IN ('cms','connecteam','annual')), source_key text NOT NULL, period_start date NOT NULL, period_end date NOT NULL, hours numeric(14,6) NOT NULL, UNIQUE(policy_id,employee_id,source,source_key));
ALTER TABLE pto_earnings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pto_earnings FROM PUBLIC,anon,authenticated;
ALTER TABLE time_off_balances ALTER COLUMN balance_hours TYPE numeric(14,6);
ALTER TABLE time_off_balances ALTER COLUMN used_hours TYPE numeric(14,6);
ALTER TABLE time_off_balances ALTER COLUMN pending_hours TYPE numeric(14,6);
ALTER TABLE time_off_accrual_log ALTER COLUMN hours TYPE numeric(14,6);
REVOKE INSERT,UPDATE,DELETE ON time_off_balances,time_off_accrual_log,time_off_requests FROM anon,authenticated;
CREATE FUNCTION pto_member(t uuid,e uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM user_profiles u WHERE u.id=e AND u.tenant_id=t AND u.is_active) OR EXISTS(SELECT 1 FROM user_tenant_assignments a JOIN user_profiles u ON u.id=a.user_id WHERE a.user_id=e AND a.tenant_id=t AND a.is_active AND u.is_active) $$;
CREATE FUNCTION pto_manager(t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT pto_member(t,auth.uid()) AND EXISTS(SELECT 1 FROM user_profiles u WHERE u.id=auth.uid() AND u.role::text IN ('owner','manager')) $$;
REVOKE ALL ON FUNCTION pto_member(uuid,uuid),pto_manager(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION pto_member(uuid,uuid),pto_manager(uuid) TO authenticated;
CREATE FUNCTION pto_eligible(p time_off_policies,e uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT pto_member(p.tenant_id,e) AND e=ANY(p.eligible_employee_ids) AND (cardinality(p.eligible_roles)=0 OR EXISTS(SELECT 1 FROM user_profiles u WHERE u.id=e AND u.role::text=ANY(p.eligible_roles))) $$;
REVOKE ALL ON FUNCTION pto_eligible(time_off_policies,uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION pto_validate_policy() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF TG_OP='DELETE' THEN IF EXISTS(SELECT 1 FROM time_off_balances WHERE policy_id=OLD.id) OR EXISTS(SELECT 1 FROM pto_earnings WHERE policy_id=OLD.id) THEN RAISE EXCEPTION 'Deactivate a policy with balance history'; END IF; RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM pto_earnings WHERE policy_id=OLD.id) AND (to_jsonb(NEW)-ARRAY['name','is_active','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['name','is_active','updated_at']) THEN RAISE EXCEPTION 'Deactivate and create a new policy to change earned benefits'; END IF;
 IF TG_OP='UPDATE' AND NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'Policy tenant cannot change'; END IF;
 IF NEW.is_active AND cardinality(NEW.eligible_employee_ids)=0 THEN RAISE EXCEPTION 'Select eligible employees'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(NEW.eligible_employee_ids) x WHERE NOT pto_member(NEW.tenant_id,x)) THEN RAISE EXCEPTION 'Employee must belong to this location'; END IF;
 IF NEW.effective_date IS NULL OR NEW.waiting_period_days<0 OR NEW.carryover_max_hours<0 OR NEW.annual_hours<0 OR NEW.max_balance_hours<0 OR cardinality(NEW.categories)=0 THEN RAISE EXCEPTION 'Invalid policy settings'; END IF;
 IF NEW.is_active AND NEW.policy_type NOT IN ('accrual','none') THEN RAISE EXCEPTION 'Only hours-worked accrual is available'; END IF;
 IF NEW.policy_type='accrual' AND (NEW.accrual_hours<=0 OR NEW.accrual_per_hours_worked<=0) THEN RAISE EXCEPTION 'Invalid accrual rate'; END IF;
 IF NEW.policy_type='fixed_annual' AND NEW.annual_hours<=0 THEN RAISE EXCEPTION 'Invalid annual hours'; END IF;
 RETURN NEW; END $$;
CREATE TRIGGER pto_policy_guard BEFORE INSERT OR UPDATE OR DELETE ON time_off_policies FOR EACH ROW EXECUTE FUNCTION pto_validate_policy();
DROP POLICY time_off_policies_insert ON time_off_policies; DROP POLICY time_off_policies_update ON time_off_policies; DROP POLICY time_off_policies_delete ON time_off_policies;
CREATE POLICY time_off_policies_insert ON time_off_policies FOR INSERT TO authenticated WITH CHECK(pto_manager(tenant_id));
CREATE POLICY time_off_policies_update ON time_off_policies FOR UPDATE TO authenticated USING(pto_manager(tenant_id)) WITH CHECK(pto_manager(tenant_id));
CREATE POLICY time_off_policies_delete ON time_off_policies FOR DELETE TO authenticated USING(pto_manager(tenant_id));
-- The ledger is replayed under a tenant lock. A correction replaces its original period.
CREATE FUNCTION pto_rebuild(p time_off_policies,e uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE y integer; first_y integer; last_y integer; credit numeric; used numeric; pending numeric; carry numeric:=0; award numeric; a record; old_row time_off_balances; bid uuid; BEGIN
 SELECT least(extract(year FROM p.effective_date)::integer,coalesce(min(extract(year FROM period_end)::integer),extract(year FROM p.effective_date)::integer)) INTO first_y FROM pto_earnings WHERE policy_id=p.id AND employee_id=e;
 last_y:=greatest(extract(year FROM current_date)::integer,coalesce((SELECT max(extract(year FROM end_date)::integer) FROM time_off_requests WHERE policy_id=p.id AND employee_id=e),0));
 FOR y IN first_y..last_y LOOP
   credit:=carry; used:=0;
   FOR a IN SELECT period_end AS event_day,hours,0 ord FROM pto_earnings WHERE policy_id=p.id AND employee_id=e AND extract(year FROM period_end)=y UNION ALL SELECT start_date,-requested_hours,1 FROM time_off_requests WHERE policy_id=p.id AND employee_id=e AND status='approved' AND extract(year FROM start_date)=y ORDER BY event_day,ord LOOP
     IF a.ord=0 THEN award:=a.hours; IF award>0 AND p.max_balance_hours IS NOT NULL THEN award:=least(award,greatest(0,p.max_balance_hours-(credit-used))); END IF; credit:=credit+award; ELSE used:=used-a.hours; END IF;
   END LOOP;
   SELECT coalesce(sum(requested_hours),0) INTO pending FROM time_off_requests WHERE policy_id=p.id AND employee_id=e AND status='pending' AND extract(year FROM start_date)=y;
   SELECT * INTO old_row FROM time_off_balances WHERE policy_id=p.id AND employee_id=e AND year=y;
   INSERT INTO time_off_balances(tenant_id,employee_id,policy_id,year,balance_hours,used_hours,pending_hours) VALUES(p.tenant_id,e,p.id,y,credit,used,pending) ON CONFLICT(tenant_id,employee_id,policy_id,year) DO UPDATE SET balance_hours=excluded.balance_hours,used_hours=excluded.used_hours,pending_hours=excluded.pending_hours,updated_at=now() RETURNING id INTO bid;
   IF (credit,used,pending) IS DISTINCT FROM (coalesce(old_row.balance_hours,0),coalesce(old_row.used_hours,0),coalesce(old_row.pending_hours,0)) THEN INSERT INTO time_off_accrual_log(tenant_id,employee_id,policy_id,balance_id,entry_type,hours,description,created_by) VALUES(p.tenant_id,e,p.id,bid,'adjustment',credit-used-pending-(coalesce(old_row.balance_hours,0)-coalesce(old_row.used_hours,0)-coalesce(old_row.pending_hours,0)),format('PTO year %s reconciled',y),auth.uid()); END IF;
   carry:=credit-used-pending;
   IF carry>0 THEN carry:=CASE p.carryover_type WHEN 'unlimited' THEN carry WHEN 'capped' THEN least(carry,p.carryover_max_hours) ELSE 0 END; END IF;
 END LOOP; END $$;
CREATE FUNCTION pto_post_period(t uuid,e uuid,src text,k text,starts date,ends date,worked numeric) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE p time_off_policies; amount numeric; BEGIN
 IF worked IS NULL OR worked<0 OR worked>24*(ends-starts+1) OR ends<starts OR ends-starts>62 THEN RAISE EXCEPTION 'Invalid worked hours'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pto:'||t::text,0));
 FOR p IN SELECT * FROM time_off_policies WHERE tenant_id=t AND accrual_source=src AND effective_date<=starts AND (is_active OR EXISTS(SELECT 1 FROM pto_earnings WHERE policy_id=time_off_policies.id AND employee_id=e AND source=src AND source_key=k)) LOOP
   IF (NOT pto_eligible(p,e) AND NOT EXISTS(SELECT 1 FROM pto_earnings WHERE policy_id=p.id AND employee_id=e AND source=src AND source_key=k)) OR ends>=current_date OR (SELECT start_date FROM user_profiles WHERE id=e)+p.waiting_period_days>starts THEN CONTINUE; END IF;
   IF EXISTS(SELECT 1 FROM pto_earnings WHERE policy_id=p.id AND employee_id=e AND source=src AND source_key<>k AND hours<>0 AND period_start<=ends AND period_end>=starts) THEN RAISE EXCEPTION 'Overlapping PTO work period'; END IF;
   IF p.policy_type='accrual' THEN amount:=worked*p.accrual_hours/p.accrual_per_hours_worked; ELSIF p.policy_type='fixed_annual' AND p.grant_method='per_pay_period' AND worked>0 THEN amount:=p.annual_hours/52; ELSE CONTINUE; END IF;
   INSERT INTO pto_earnings(tenant_id,employee_id,policy_id,source,source_key,period_start,period_end,hours) VALUES(t,e,p.id,src,k,starts,ends,amount) ON CONFLICT(policy_id,employee_id,source,source_key) DO UPDATE SET hours=excluded.hours;
   PERFORM pto_rebuild(p,e);
 END LOOP; END $$;
CREATE FUNCTION pto_timesheet_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
 IF NEW.status='approved' THEN PERFORM pto_post_period(NEW.tenant_id,NEW.employee_id,'cms',NEW.id::text,NEW.period_start,NEW.period_end,NEW.total_regular_hours);
 ELSIF TG_OP='UPDATE' AND OLD.status='approved' THEN PERFORM pto_post_period(NEW.tenant_id,NEW.employee_id,'cms',NEW.id::text,OLD.period_start,OLD.period_end,0); END IF; RETURN NEW; END $$;
CREATE TRIGGER pto_timesheet_post AFTER INSERT OR UPDATE ON timesheet_approvals FOR EACH ROW EXECUTE FUNCTION pto_timesheet_trigger();
CREATE FUNCTION post_connecteam_pto(t uuid,tip_employee uuid,week date,worked numeric) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE e uuid; BEGIN SELECT user_profile_id INTO e FROM tip_employees WHERE tenant_id=t AND id=tip_employee; IF e IS NOT NULL THEN PERFORM pto_post_period(t,e,'connecteam',week::text,week,week+6,worked); END IF; END $$;
REVOKE ALL ON FUNCTION post_connecteam_pto(uuid,uuid,date,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION post_connecteam_pto(uuid,uuid,date,numeric) TO service_role;
CREATE FUNCTION pto_refresh(t uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE p time_off_policies; e record; y integer; BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('pto:'||t::text,0));
 FOR e IN SELECT * FROM timesheet_approvals WHERE tenant_id=t AND status='approved' AND period_end<current_date AND NOT EXISTS(SELECT 1 FROM pto_earnings WHERE source='cms' AND source_key=timesheet_approvals.id::text) LOOP PERFORM pto_post_period(t,e.employee_id,'cms',e.id::text,e.period_start,e.period_end,e.total_regular_hours); END LOOP;
 FOR p IN SELECT * FROM time_off_policies WHERE tenant_id=t LOOP FOR e IN SELECT id,start_date FROM user_profiles WHERE tenant_id=t AND (pto_eligible(p,id) OR EXISTS(SELECT 1 FROM time_off_balances WHERE policy_id=p.id AND employee_id=user_profiles.id)) LOOP
   IF p.is_active AND p.policy_type='fixed_annual' AND p.grant_method='upfront' AND pto_eligible(p,e.id) AND p.effective_date<=current_date AND (e.start_date IS NOT NULL OR p.waiting_period_days=0) AND (e.start_date IS NULL OR e.start_date+p.waiting_period_days<=current_date) THEN
     FOR y IN extract(year FROM p.effective_date)::integer..extract(year FROM current_date)::integer LOOP
       INSERT INTO pto_earnings(tenant_id,employee_id,policy_id,source,source_key,period_start,period_end,hours) VALUES(t,e.id,p.id,'annual',y::text,greatest(p.effective_date,make_date(y,1,1)),greatest(p.effective_date,make_date(y,1,1)),p.annual_hours) ON CONFLICT DO NOTHING;
     END LOOP;
   END IF;
   PERFORM pto_rebuild(p,e.id);
 END LOOP; END LOOP; END $$;
CREATE FUNCTION refresh_pto_balances(t uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN IF NOT pto_manager(t) THEN RAISE EXCEPTION 'Manager access required'; END IF; PERFORM pto_refresh(t); END $$;
REVOKE ALL ON FUNCTION refresh_pto_balances(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION refresh_pto_balances(uuid) TO authenticated;
CREATE FUNCTION refresh_all_pto_balances() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE t uuid; BEGIN FOR t IN SELECT DISTINCT tenant_id FROM time_off_policies LOOP PERFORM pto_refresh(t); END LOOP; END $$;
REVOKE ALL ON FUNCTION refresh_all_pto_balances() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION refresh_all_pto_balances() TO service_role;
CREATE FUNCTION submit_time_off(t uuid,starts date,ends date,cat text,why text,pid uuid DEFAULT NULL,hours numeric DEFAULT 0) RETURNS time_off_requests LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE p time_off_policies; r time_off_requests; BEGIN
 IF NOT pto_member(t,auth.uid()) OR starts IS NULL OR ends IS NULL OR ends<starts OR ends-starts>366 OR cat NOT IN ('vacation','sick','personal','bereavement','other') OR hours IS NULL OR hours<0 OR hours>24*(ends-starts+1) THEN RAISE EXCEPTION 'Invalid leave request'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pto:'||t::text,0));
 IF pid IS NOT NULL THEN SELECT * INTO p FROM time_off_policies WHERE id=pid AND tenant_id=t; IF NOT FOUND OR NOT pto_eligible(p,auth.uid()) OR p.policy_type='none' OR NOT cat=ANY(p.categories) OR starts<p.effective_date OR hours<=0 OR extract(year FROM starts)<>extract(year FROM ends) THEN RAISE EXCEPTION 'Invalid paid leave policy or hours'; END IF;
 ELSIF hours<>0 THEN RAISE EXCEPTION 'Choose a paid leave policy'; END IF;
 INSERT INTO time_off_requests(tenant_id,employee_id,start_date,end_date,category,reason,policy_id,requested_hours) VALUES(t,auth.uid(),starts,ends,cat::time_off_category,why,pid,hours) RETURNING * INTO r;
 IF pid IS NOT NULL THEN PERFORM pto_refresh(t); IF EXISTS(SELECT 1 FROM time_off_balances WHERE policy_id=pid AND employee_id=auth.uid() AND balance_hours-used_hours-pending_hours<0) THEN RAISE EXCEPTION 'Insufficient PTO hours'; END IF; END IF;
 RETURN r; END $$;
CREATE FUNCTION review_time_off(rid uuid,new_status text,notes text DEFAULT NULL) RETURNS time_off_requests LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE r time_off_requests; BEGIN
 SELECT * INTO r FROM time_off_requests WHERE id=rid; IF NOT FOUND OR NOT pto_member(r.tenant_id,auth.uid()) THEN RAISE EXCEPTION 'Request unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('pto:'||r.tenant_id::text,0)); SELECT * INTO r FROM time_off_requests WHERE id=rid FOR UPDATE;
 IF new_status='cancelled' THEN IF r.status NOT IN ('pending','approved') OR (r.employee_id<>auth.uid() AND NOT pto_manager(r.tenant_id)) OR (r.status='approved' AND NOT pto_manager(r.tenant_id)) THEN RAISE EXCEPTION 'Cannot cancel request'; END IF;
 ELSIF new_status IN ('approved','denied') THEN IF r.status<>'pending' OR r.employee_id=auth.uid() OR NOT EXISTS(SELECT 1 FROM user_profiles WHERE id=auth.uid() AND role::text IN ('owner','manager','lead')) OR (NOT pto_manager(r.tenant_id) AND EXISTS(SELECT 1 FROM user_profiles WHERE id=r.employee_id AND manager_id IS NOT NULL AND manager_id<>auth.uid())) THEN RAISE EXCEPTION 'Approver required'; END IF;
 ELSE RAISE EXCEPTION 'Invalid status'; END IF;
 UPDATE time_off_requests SET status=new_status::time_off_status,reviewed_by=auth.uid(),reviewed_at=now(),review_notes=notes,updated_at=now() WHERE id=rid RETURNING * INTO r;
 IF r.policy_id IS NOT NULL THEN PERFORM pto_refresh(r.tenant_id); IF new_status='approved' AND EXISTS(SELECT 1 FROM time_off_balances WHERE policy_id=r.policy_id AND employee_id=r.employee_id AND balance_hours-used_hours-pending_hours<0) THEN RAISE EXCEPTION 'Insufficient PTO hours'; END IF; END IF;
 RETURN r; END $$;
REVOKE ALL ON FUNCTION submit_time_off(uuid,date,date,text,text,uuid,numeric),review_time_off(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION submit_time_off(uuid,date,date,text,text,uuid,numeric),review_time_off(uuid,text,text) TO authenticated;
REVOKE ALL ON FUNCTION pto_rebuild(time_off_policies,uuid),pto_post_period(uuid,uuid,text,text,date,date,numeric),pto_refresh(uuid),pto_timesheet_trigger(),pto_validate_policy() FROM PUBLIC,anon,authenticated;
COMMIT;
