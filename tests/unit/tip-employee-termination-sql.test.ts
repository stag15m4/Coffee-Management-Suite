import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Verifies the exact WHERE-clause condition used by POST /api/tip-payouts/
// calculate and /approve (server/routes/tips.ts) against a real Postgres
// engine — a mocked db.execute would only prove the code builds *some*
// query, not that this specific boolean logic is correct.
const WEEK_FILTER = `
  (te.termination_date IS NULL OR teh.week_key <= te.termination_date)
  AND (te.is_active IS DISTINCT FROM false OR te.termination_date IS NOT NULL)
  AND te.tip_eligible IS DISTINCT FROM false
`;

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE tip_employees(
      id uuid PRIMARY KEY, name text, is_active boolean, tip_eligible boolean, termination_date date
    );
    CREATE TABLE tip_employee_hours(employee_id uuid, week_key date, hours numeric);

    -- Still active, never terminated
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000001','Active',true,true,NULL);
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000001','2026-11-23',20);
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000001','2026-11-30',20);

    -- Terminated mid-week (Wed 11/25) and deactivated immediately
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000002','Terminated',false,true,'2026-11-25');
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000002','2026-11-23',18);
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000002','2026-11-30',0);

    -- Terminated but manager forgot to flip is_active off
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000003','ForgotToggle',true,true,'2026-11-25');
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000003','2026-11-23',12);
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000003','2026-11-30',5);

    -- Old-style deactivation, no termination date (pre-existing behavior)
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000004','OldInactive',false,true,NULL);
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000004','2026-11-23',8);

    -- Terminated but not tip-eligible (tip_eligible always wins, unrelated axis)
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000005','NoTips',false,false,'2026-11-25');
    INSERT INTO tip_employee_hours VALUES ('00000000-0000-0000-0000-000000000005','2026-11-23',7);
  `);
});

afterAll(async () => {
  await db?.close();
});

async function includedEmployeeIds(weekKey: string): Promise<string[]> {
  const result = await db.query<{ name: string }>(`
    SELECT te.name
    FROM tip_employee_hours teh
    JOIN tip_employees te ON te.id = teh.employee_id
    WHERE teh.week_key = '${weekKey}'
      AND ${WEEK_FILTER}
    ORDER BY te.name
  `);
  return result.rows.map((r) => r.name);
}

describe('termination_date week-eligibility filter', () => {
  it('counts an active employee every week', async () => {
    expect(await includedEmployeeIds('2026-11-23')).toContain('Active');
    expect(await includedEmployeeIds('2026-11-30')).toContain('Active');
  });

  it('counts a terminated-and-deactivated employee for the week containing their last day', async () => {
    expect(await includedEmployeeIds('2026-11-23')).toContain('Terminated');
  });

  it('excludes a terminated-and-deactivated employee from weeks after their last day', async () => {
    expect(await includedEmployeeIds('2026-11-30')).not.toContain('Terminated');
  });

  it('still excludes a terminated employee from later weeks even if is_active was never flipped off', async () => {
    expect(await includedEmployeeIds('2026-11-23')).toContain('ForgotToggle');
    expect(await includedEmployeeIds('2026-11-30')).not.toContain('ForgotToggle');
  });

  it('keeps excluding an old-style deactivated employee with no termination date', async () => {
    expect(await includedEmployeeIds('2026-11-23')).not.toContain('OldInactive');
  });

  it('excludes a non-tip-eligible employee regardless of termination date', async () => {
    expect(await includedEmployeeIds('2026-11-23')).not.toContain('NoTips');
  });
});
