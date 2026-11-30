import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Verifies the exact query used by POST /api/special-events/calculate and
// /approve (server/routes/specialEvents.ts) against a real Postgres engine.
// Unlike the weekly tip pool, a special event's roster is deliberately NOT
// filtered by tip_employees.is_active or tip_eligible: the shop's policy is
// "if you don't work the event, you don't get any of its tips," so the mere
// existence of an hours row for that event is the sole "worked it" signal
// (a manager only logs hours for whoever actually worked it).
const EVENT_HOURS_QUERY = `
  SELECT seh.employee_id, seh.hours, te.name AS employee_name
  FROM special_event_hours seh
  JOIN tip_employees te ON te.id = seh.employee_id
  WHERE seh.event_id = $1
  ORDER BY te.name
`;

let db: PGlite;
const EVENT_A = '00000000-0000-0000-0000-0000000000a1';
const EVENT_B = '00000000-0000-0000-0000-0000000000a2';

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE tip_employees(
      id uuid PRIMARY KEY, name text, is_active boolean, tip_eligible boolean
    );
    CREATE TABLE special_event_hours(event_id uuid, employee_id uuid, hours numeric);

    -- Normal active, tip-eligible employee who worked the event
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000001','Active',true,true);
    INSERT INTO special_event_hours VALUES ('${EVENT_A}','00000000-0000-0000-0000-000000000001',6);

    -- Deactivated for the regular weekly pool, but picked up a one-off event shift
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000002','Inactive',false,true);
    INSERT INTO special_event_hours VALUES ('${EVENT_A}','00000000-0000-0000-0000-000000000002',4);

    -- Not tip-eligible for the weekly pool (e.g. a manager), but worked this event
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000003','NotTipEligible',true,false);
    INSERT INTO special_event_hours VALUES ('${EVENT_A}','00000000-0000-0000-0000-000000000003',3);

    -- Active and tip-eligible, but did NOT work this event -- no hours row at all
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000004','DidNotWork',true,true);

    -- Worked a different event entirely
    INSERT INTO tip_employees VALUES ('00000000-0000-0000-0000-000000000005','OtherEvent',true,true);
    INSERT INTO special_event_hours VALUES ('${EVENT_B}','00000000-0000-0000-0000-000000000005',5);
  `);
});

afterAll(async () => {
  await db?.close();
});

async function workedNames(eventId: string): Promise<string[]> {
  const result = await db.query<{ employee_name: string }>(EVENT_HOURS_QUERY, [eventId]);
  return result.rows.map((r) => r.employee_name);
}

describe('special event hours query', () => {
  it('includes everyone with a logged hours row, regardless of is_active or tip_eligible', async () => {
    const names = await workedNames(EVENT_A);
    expect(names.sort()).toEqual(['Active', 'Inactive', 'NotTipEligible']);
  });

  it('excludes an otherwise-eligible employee who simply has no hours row for this event', async () => {
    expect(await workedNames(EVENT_A)).not.toContain('DidNotWork');
  });

  it('scopes strictly to the given event -- hours logged for a different event never leak in', async () => {
    expect(await workedNames(EVENT_A)).not.toContain('OtherEvent');
    expect(await workedNames(EVENT_B)).toEqual(['OtherEvent']);
  });
});
