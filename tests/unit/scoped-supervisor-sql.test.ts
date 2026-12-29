import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const t = '00000000-0000-0000-0000-000000000100';
const other = '00000000-0000-0000-0000-000000000200';
const lead = '00000000-0000-0000-0000-000000000001';
const staff = '00000000-0000-0000-0000-000000000002';
const outsider = '00000000-0000-0000-0000-000000000003';
const boss = '00000000-0000-0000-0000-000000000004';
let db: PGlite;

async function asUser<T>(id: string, action: () => Promise<T>): Promise<T> {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec('SET ROLE authenticated');
  try {
    return await action();
  } finally {
    await db.exec('RESET ROLE');
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE tenants(id uuid PRIMARY KEY,is_active boolean DEFAULT true,parent_tenant_id uuid);
    CREATE TABLE user_tenant_assignments(user_id uuid,tenant_id uuid,role text,is_active boolean);
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,tenant_id uuid,full_name text,role text,is_active boolean DEFAULT true,hourly_rate numeric,annual_salary numeric,pay_frequency text);
    CREATE TYPE user_role AS ENUM('employee','lead','manager','owner');
    CREATE TABLE platform_admins(id uuid PRIMARY KEY,is_active boolean);
    CREATE TABLE tenant_role_settings(tenant_id uuid,role text,manage_tasks boolean DEFAULT false,manage_orders boolean DEFAULT false,manage_equipment boolean DEFAULT false);
    CREATE FUNCTION can_access_tenant(t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM user_profiles WHERE id=auth.uid() AND tenant_id=t) OR EXISTS(SELECT 1 FROM user_tenant_assignments WHERE user_id=auth.uid() AND tenant_id=t AND is_active) $$;
    CREATE FUNCTION can_read_tenant_data(t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT can_access_tenant(t) $$;
    CREATE FUNCTION get_tenant_enabled_modules(t uuid) RETURNS text[] LANGUAGE sql STABLE AS $$ SELECT ARRAY['calendar-workforce','cash-deposit','admin-tasks','bulk-ordering','document-library']::text[] $$;
    CREATE FUNCTION pto_member(t uuid,u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM user_profiles WHERE id=u AND tenant_id=t AND is_active) OR EXISTS(SELECT 1 FROM user_tenant_assignments WHERE user_id=u AND tenant_id=t AND is_active) $$;
    CREATE FUNCTION pto_manager(t uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT pto_member(t,auth.uid()) AND EXISTS(SELECT 1 FROM user_profiles WHERE id=auth.uid() AND role IN ('manager','owner')) $$;
    CREATE FUNCTION pto_refresh(t uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
    CREATE TYPE time_off_status AS ENUM('pending','approved','denied','cancelled');
    CREATE TABLE time_off_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,employee_id uuid,start_date date,end_date date,status time_off_status DEFAULT 'pending',reason text,policy_id uuid,reviewed_by uuid,reviewed_at timestamptz,review_notes text,updated_at timestamptz);
    CREATE TABLE time_off_balances(policy_id uuid,tenant_id uuid,employee_id uuid,balance_hours numeric,used_hours numeric,pending_hours numeric);
    CREATE TABLE time_off_accrual_log(tenant_id uuid,employee_id uuid);
    CREATE TABLE timesheet_approvals(tenant_id uuid,employee_id uuid,manager_notes text);
    CREATE VIEW user_pay_rates AS SELECT id,tenant_id,hourly_rate,annual_salary,pay_frequency FROM user_profiles WHERE can_access_tenant(tenant_id);
    CREATE TABLE tip_employees(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,name text,is_active boolean,schedule_color text,user_profile_id uuid,pin text);
    CREATE TABLE shifts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,employee_id uuid,tip_employee_id uuid,status text,acceptance text,accepted_at timestamptz,decline_reason text,updated_at timestamptz,start_time time);
    CREATE TABLE time_clock_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,employee_id uuid,tip_employee_id uuid,clock_in timestamptz,clock_out timestamptz,notes text);
    CREATE TABLE time_clock_breaks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,time_clock_entry_id uuid,break_start timestamptz,break_end timestamptz);
    CREATE TABLE cash_activity(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,drawer_date date,gross_revenue numeric,starting_drawer numeric,cash_sales numeric,actual_deposit numeric,tip_pool numeric,owner_tips numeric,pay_in numeric,pay_out numeric,cash_refund numeric,transaction_count integer,notes text,UNIQUE(tenant_id,drawer_date));
    CREATE TABLE audit_logs(tenant_id uuid,actor_id uuid,action text,resource_type text,resource_id uuid,new_value jsonb);
    CREATE TABLE admin_tasks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,title text,description text,assigned_to uuid,created_by uuid,due_date date,is_admin_only boolean DEFAULT false,status text DEFAULT 'pending',recurrence text DEFAULT 'none',category_id uuid,priority text DEFAULT 'medium',parent_task_id uuid,created_at timestamptz DEFAULT now(),completed_at timestamptz,completed_by uuid,updated_at timestamptz);
    CREATE TABLE coffee_order_history(id uuid DEFAULT gen_random_uuid(),tenant_id uuid,sent_to_vendor boolean,received_at timestamptz,total_cost numeric);
    CREATE TABLE documents(id uuid DEFAULT gen_random_uuid(),tenant_id uuid,uploaded_by uuid,min_role_required user_role,title text);
    CREATE TABLE ingredients(id uuid DEFAULT gen_random_uuid(),tenant_id uuid,price numeric);
    DO $$ DECLARE tbl text; BEGIN FOREACH tbl IN ARRAY ARRAY['tip_employees','time_off_requests','shifts','cash_activity','admin_tasks','coffee_order_history','documents','ingredients','time_clock_entries','time_clock_breaks','time_off_balances','time_off_accrual_log','timesheet_approvals','audit_logs','tenant_role_settings'] LOOP
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tbl);
      EXECUTE format('CREATE POLICY existing_tenant ON %I FOR ALL TO authenticated USING(can_access_tenant(tenant_id)) WITH CHECK(can_access_tenant(tenant_id))',tbl);
    END LOOP; END $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    INSERT INTO tenants(id,is_active) VALUES ('${t}',true),('${other}',true);
    INSERT INTO user_profiles(id,tenant_id,full_name,role,is_active) VALUES ('${lead}','${t}','Lead','lead',true),('${staff}','${t}','Staff','employee',true),('${outsider}','${other}','Other','employee',true),('${boss}','${t}','Boss','manager',true);
    INSERT INTO tenant_role_settings(tenant_id,role) VALUES ('${t}','lead'),('${other}','lead');
    INSERT INTO time_off_requests(tenant_id,employee_id,start_date,end_date,reason) VALUES ('${t}','${staff}',current_date,current_date+1,'private health information');
    INSERT INTO time_clock_entries(tenant_id,employee_id,clock_in,notes) VALUES ('${t}','${staff}',now()-interval '2 hours','private notes');
    INSERT INTO admin_tasks(tenant_id,title,assigned_to,is_admin_only) VALUES ('${t}','Clean bar','${staff}',false),('${t}','Confidential','${staff}',true),('${other}','Different store','${outsider}',false);
    INSERT INTO ingredients(tenant_id,price) VALUES ('${t}',15);
    INSERT INTO shifts(tenant_id,employee_id,status,start_time) VALUES ('${t}','${staff}','published','09:00');
    INSERT INTO documents(tenant_id,uploaded_by,min_role_required,title) VALUES ('${t}','${boss}','manager','Management only'),('${t}','${boss}','employee','Staff guide');
    INSERT INTO time_off_balances(tenant_id,employee_id,balance_hours) VALUES ('${t}','${staff}',10);
    INSERT INTO timesheet_approvals(tenant_id,employee_id,manager_notes) VALUES ('${t}','${staff}','Private payroll note');
    UPDATE user_profiles SET hourly_rate=10 WHERE id='${staff}';
    INSERT INTO time_clock_breaks(tenant_id,time_clock_entry_id,break_start,break_end) SELECT tenant_id,id,now()-interval '1 hour',now()-interval '50 minutes' FROM time_clock_entries;
  `);
  await db.exec(
    readFileSync(new URL('../../supabase-migrations/169_scoped_supervisor_permissions.sql', import.meta.url), 'utf8')
  );
  await db.exec(
    readFileSync(
      new URL('../../supabase-migrations/170_scoped_location_personnel_boundary.sql', import.meta.url),
      'utf8'
    )
  );
}, 30000);

afterAll(async () => {
  await db?.close();
});

describe('scoped supervisor delegation', () => {
  it('denies new capabilities by default, with no raw financial or leave data', async () => {
    await asUser(lead, async () => {
      expect((await db.query('SELECT supervisor_can($1,$2) AS allowed', [t, 'submit_cash_deposits'])).rows[0]).toEqual({
        allowed: false,
      });
      await expect(db.query('SELECT * FROM supervisor_attendance($1)', [t])).rejects.toThrow('Permission denied');
      expect((await db.query('SELECT * FROM ingredients')).rows).toHaveLength(0);
      expect((await db.query('SELECT * FROM time_off_requests')).rows).toHaveLength(0);
    });
  });
  it('allows only projected team attendance and leave for opted-in lead, never cross-tenant or employee', async () => {
    await db.query('UPDATE tenant_role_settings SET view_team_attendance=true,view_team_time_off=true');
    const requestId = (await db.query<{ id: string }>('SELECT id FROM time_off_requests')).rows[0].id;
    await asUser(lead, async () => {
      const attendance = (await db.query('SELECT * FROM supervisor_attendance($1)', [t])).rows;
      expect(attendance).toHaveLength(1);
      expect(attendance[0]).not.toHaveProperty('notes');
      const leave = (await db.query('SELECT * FROM supervisor_time_off($1)', [t])).rows;
      expect(leave).toHaveLength(1);
      expect(leave[0]).not.toHaveProperty('reason');
      await expect(db.query('SELECT * FROM supervisor_time_off($1)', [other])).rejects.toThrow('Permission denied');
      await expect(db.query("SELECT review_time_off($1,'approved')", [requestId])).rejects.toThrow('Approver required');
    });
    await asUser(staff, async () => {
      await expect(db.query('SELECT * FROM supervisor_attendance($1)', [t])).rejects.toThrow('Permission denied');
    });
  });
  it('submits deposits without history or overwrite, recording the real actor', async () => {
    await db.query('UPDATE tenant_role_settings SET submit_cash_deposits=true');
    const payload = {
      drawer_date: new Date().toISOString().slice(0, 10),
      gross_revenue: 300,
      starting_drawer: 200,
      cash_sales: 100,
      actual_deposit: 100,
      tip_pool: 0,
      owner_tips: 0,
      pay_in: 0,
      pay_out: 0,
      cash_refund: 0,
      transaction_count: 10,
    };
    await asUser(lead, async () => {
      await db.query('SELECT supervisor_submit_deposit($1,$2::jsonb)', [t, JSON.stringify(payload)]);
      expect((await db.query('SELECT * FROM cash_activity')).rows).toHaveLength(0);
      await expect(
        db.query('SELECT supervisor_submit_deposit($1,$2::jsonb)', [t, JSON.stringify(payload)])
      ).rejects.toThrow('already been recorded');
      await expect(
        db.query('SELECT supervisor_submit_deposit($1,$2::jsonb)', [other, JSON.stringify(payload)])
      ).rejects.toThrow('Permission denied');
    });
    expect((await db.query('SELECT submitted_by FROM cash_activity')).rows[0]).toEqual({ submitted_by: lead });
    expect((await db.query('SELECT actor_id FROM audit_logs')).rows[0]).toEqual({ actor_id: lead });
    await asUser(boss, async () => expect((await db.query('SELECT * FROM cash_activity')).rows).toHaveLength(1));
  });
  it('excludes confidential tasks and permits delegated assignment to same-tenant staff', async () => {
    await db.query('UPDATE tenant_role_settings SET manage_tasks=true');
    await asUser(lead, async () => {
      expect((await db.query('SELECT title FROM staff_tasks($1)', [t])).rows).toEqual([{ title: 'Clean bar' }]);
      await expect(
        db.query('SELECT staff_assign_task($1,$2,$3,$4,NULL)', [t, 'Invalid', '', outsider])
      ).rejects.toThrow('Invalid task or assignee');
      await db.query('SELECT staff_assign_task($1,$2,$3,$4,NULL)', [t, 'Check fridge', '', staff]);
      expect((await db.query('SELECT * FROM admin_tasks')).rows).toHaveLength(0);
    });
    await asUser(staff, async () => {
      const rows = (await db.query<{ id: string; title: string }>('SELECT id,title FROM staff_tasks($1)', [t])).rows;
      expect(rows.map((r) => r.title).sort()).toEqual(['Check fridge', 'Clean bar']);
      await db.query('SELECT staff_complete_task($1,$2)', [t, rows[0].id]);
      await expect(db.query('SELECT staff_assign_task($1,$2,$3,$4,NULL)', [t, 'No', '', staff])).rejects.toThrow(
        'Permission denied'
      );
    });
  });
  it('uses the assigned Lead role, not the more privileged home role', async () => {
    await db.query("UPDATE user_profiles SET role='manager' WHERE id=$1", [outsider]);
    await db.query("INSERT INTO user_tenant_assignments VALUES ($1,$2,'lead',true)", [outsider, t]);
    await asUser(outsider, async () => {
      expect((await db.query('SELECT scoped_staff_role($1) AS role', [t])).rows[0]).toEqual({ role: 'lead' });
      expect((await db.query('SELECT * FROM time_clock_entries WHERE tenant_id=$1', [t])).rows).toHaveLength(0);
      expect((await db.query('SELECT * FROM time_clock_breaks WHERE tenant_id=$1', [t])).rows).toHaveLength(0);
      expect((await db.query('SELECT * FROM time_off_balances WHERE tenant_id=$1', [t])).rows).toHaveLength(0);
      expect((await db.query('SELECT * FROM timesheet_approvals WHERE tenant_id=$1', [t])).rows).toHaveLength(0);
      expect((await db.query('SELECT * FROM user_pay_rates WHERE tenant_id=$1', [t])).rows).toHaveLength(0);
      expect((await db.query('SELECT title FROM documents WHERE tenant_id=$1', [t])).rows).toEqual([
        { title: 'Staff guide' },
      ]);
      expect((await db.query('DELETE FROM shifts WHERE tenant_id=$1 RETURNING id', [t])).rows).toHaveLength(0);
      expect((await db.query('SELECT * FROM supervisor_attendance($1)', [t])).rows).toHaveLength(1);
    });
    await asUser(boss, async () => {
      expect((await db.query('SELECT * FROM time_clock_entries WHERE tenant_id=$1', [t])).rows).toHaveLength(1);
      expect((await db.query('SELECT * FROM user_pay_rates WHERE tenant_id=$1', [t])).rows).toHaveLength(3);
      expect((await db.query('SELECT * FROM documents WHERE tenant_id=$1', [t])).rows).toHaveLength(2);
      expect((await db.query('SELECT * FROM shifts WHERE tenant_id=$1', [t])).rows).toHaveLength(1);
    });
    await asUser(staff, async () => {
      expect((await db.query('SELECT * FROM time_clock_entries WHERE tenant_id=$1', [t])).rows).toHaveLength(1);
      expect((await db.query('SELECT * FROM time_clock_breaks WHERE tenant_id=$1', [t])).rows).toHaveLength(1);
      expect((await db.query('SELECT * FROM user_pay_rates WHERE tenant_id=$1', [t])).rows).toHaveLength(1);
    });
  });
});
