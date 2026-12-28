import { describe, it } from 'vitest';

describe('PTO accounting migration', () => {
  it('earns, reserves, approves and corrects hours in the database', async () => {
    const db = new (await import('@electric-sql/pglite')).PGlite();
    const root = new URL('../../', import.meta.url).pathname;
    const { readFileSync } = await import('node:fs');
    const q = async (s) => db.exec(s);
    await q(
      `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; CREATE TYPE user_role AS ENUM('owner','manager','lead','employee'); CREATE TYPE time_off_category AS ENUM('vacation','sick','personal','bereavement','other'); CREATE TYPE time_off_status AS ENUM('pending','approved','denied','cancelled'); CREATE TABLE tenants(id uuid PRIMARY KEY); CREATE TABLE user_profiles(id uuid PRIMARY KEY REFERENCES auth.users,tenant_id uuid REFERENCES tenants,full_name text,role user_role,is_active boolean DEFAULT true,start_date date,manager_id uuid); CREATE TABLE user_tenant_assignments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid REFERENCES auth.users,tenant_id uuid REFERENCES tenants,role user_role,is_active boolean); CREATE TABLE platform_admins(id uuid PRIMARY KEY,is_active boolean); CREATE TABLE tip_employees(id uuid PRIMARY KEY,tenant_id uuid,user_profile_id uuid); CREATE TABLE timesheet_approvals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,employee_id uuid,period_start date,period_end date,status text,total_regular_hours numeric); CREATE FUNCTION can_read_tenant_data(t uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$; CREATE FUNCTION can_access_tenant(t uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$; CREATE FUNCTION has_role_or_higher(r user_role) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;`
    );
    let s = readFileSync(root + 'supabase-migrations/071_calendar_workforce_schema.sql', 'utf8');
    await q(
      s.slice(
        s.indexOf('CREATE TABLE IF NOT EXISTS time_off_requests'),
        s.indexOf('CREATE INDEX IF NOT EXISTS idx_time_off_tenant')
      )
    );
    await q(readFileSync(root + 'supabase-migrations/127_time_off_policies.sql', 'utf8'));
    await q(readFileSync(root + 'supabase-migrations/168_pto_lifecycle.sql', 'utf8'));

    const t = '00000000-0000-0000-0000-000000000101',
      m = '00000000-0000-0000-0000-000000000102',
      e = '00000000-0000-0000-0000-000000000103';
    await db.query('INSERT INTO tenants VALUES ($1)', [t]);
    await db.query('INSERT INTO auth.users VALUES ($1),($2)', [m, e]);
    await db.query(
      "INSERT INTO user_profiles(id,tenant_id,full_name,role,start_date) VALUES ($1,$3,'Boss','manager','2024-01-01'),($2,$3,'Staff','employee','2024-01-01')",
      [m, e, t]
    );
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [m]);
    const pol = await db.query(
      "INSERT INTO time_off_policies(tenant_id,name,policy_type,categories,accrual_hours,accrual_per_hours_worked,eligible_employee_ids,is_active,effective_date) VALUES ($1,'PTO','accrual','{vacation}',1,10,ARRAY[$2]::uuid[],true,'2026-01-01') RETURNING id",
      [t, e]
    );
    const id = pol.rows[0].id;
    await db.query(
      "INSERT INTO timesheet_approvals(tenant_id,employee_id,period_start,period_end,status,total_regular_hours) VALUES($1,$2,'2026-01-05','2026-01-11','approved',40)",
      [t, e]
    );
    let b = await db.query('SELECT balance_hours,used_hours,pending_hours FROM time_off_balances WHERE policy_id=$1', [
      id,
    ]);
    if (Number(b.rows[0].balance_hours) !== 4) throw new Error('Expected four earned hours');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [e]);
    await db.query("SELECT submit_time_off($1,'2026-01-15','2026-01-15','vacation',NULL,$2,3)", [t, id]);
    b = await db.query(
      'SELECT balance_hours,used_hours,pending_hours FROM time_off_balances WHERE policy_id=$1 AND year=2026',
      [id]
    );
    if (Number(b.rows[0].pending_hours) !== 3) throw new Error('Expected three reserved hours');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [m]);
    await db.query("SELECT review_time_off(id,'approved',NULL) FROM time_off_requests LIMIT 1");
    b = await db.query(
      'SELECT balance_hours,used_hours,pending_hours FROM time_off_balances WHERE policy_id=$1 AND year=2026',
      [id]
    );
    if (Number(b.rows[0].used_hours) !== 3 || Number(b.rows[0].pending_hours) !== 0)
      throw new Error('Approval did not move reserved hours to used');
    await db.query('UPDATE timesheet_approvals SET total_regular_hours=20 WHERE employee_id=$1', [e]);
    b = await db.query('SELECT balance_hours,used_hours FROM time_off_balances WHERE policy_id=$1 AND year=2026', [id]);
    if (Number(b.rows[0].balance_hours) !== 2 || Number(b.rows[0].used_hours) !== 3)
      throw new Error('Correction should replace earnings');
    await db.close();
  }, 60000);
});
