import { describe, it, expect } from 'vitest';
import {
  isEmployeeActive,
  isEmployeeActiveForWeek,
  isEmployeeTipEligible,
  TipEmployee,
} from '../../client/src/components/tip-payout/types';

const emp = (overrides: Partial<TipEmployee> = {}): TipEmployee => ({
  id: overrides.id ?? 'e1',
  tenant_id: 't1',
  name: overrides.name ?? 'Employee',
  is_active: true,
  tip_eligible: true,
  // `??` treats an explicit null the same as undefined, which would
  // silently coalesce a deliberate `is_active: null` override back to
  // true — the opposite of what these tests need to exercise. Spreading
  // overrides last preserves an explicit null.
  ...overrides,
});

describe('isEmployeeActive', () => {
  // Older tip_employees rows predate is_active being consistently set, and
  // server code elsewhere (e.g. squareService's employee matching: "is_active
  // IS NULL OR is_active = true") already treats a null row as active. This
  // is the contract loadEmployees() must honor when building the list that
  // feeds the weekly hours dropdown.
  it('treats null as active', () => {
    expect(isEmployeeActive(emp({ is_active: null }))).toBe(true);
  });

  it('treats explicit true as active', () => {
    expect(isEmployeeActive(emp({ is_active: true }))).toBe(true);
  });

  it('treats explicit false as inactive', () => {
    expect(isEmployeeActive(emp({ is_active: false }))).toBe(false);
  });
});

describe('isEmployeeTipEligible', () => {
  it('treats null as eligible', () => {
    expect(isEmployeeTipEligible(emp({ tip_eligible: null }))).toBe(true);
  });

  it('treats explicit false as ineligible', () => {
    expect(isEmployeeTipEligible(emp({ tip_eligible: false }))).toBe(false);
  });
});

describe('the active-employee list loadEmployees() builds', () => {
  // Regression test for the reported bug: employees (e.g. with a null
  // is_active from before that column was consistently populated) were
  // silently missing from the weekly Tip Payout hours entry, forcing staff
  // to re-add them and hand-enter their hours every week. The bug was a
  // plain `employee.is_active` truthy filter, which excludes null. Manage
  // Employees uses isEmployeeActive() for its "Inactive" badge, so the same
  // employee looked perfectly active there — nothing pointed at why they
  // were missing from hours entry specifically.
  const roster = [
    emp({ id: '1', name: 'Lauren', is_active: null }),
    emp({ id: '2', name: 'Isabella', is_active: null }),
    emp({ id: '3', name: 'Active Andy', is_active: true }),
    emp({ id: '4', name: 'Deactivated Dana', is_active: false }),
  ];

  it('the old plain-truthy filter drops null-active employees (documents the bug)', () => {
    const buggy = roster.filter((e) => e.is_active);
    expect(buggy.map((e) => e.name)).toEqual(['Active Andy']);
  });

  it('filtering with isEmployeeActive keeps null-active employees, excludes only explicit false', () => {
    const fixed = roster.filter(isEmployeeActive);
    expect(fixed.map((e) => e.name).sort()).toEqual(['Active Andy', 'Isabella', 'Lauren']);
  });
});

describe('isEmployeeActiveForWeek', () => {
  // Client-side mirror of the SQL condition in POST /api/tip-payouts/
  // calculate and /approve (tested directly in tests/unit/
  // tip-employee-termination-sql.test.ts) — drives which employees still
  // show up in the weekly hours dropdown.
  it('treats a plain active employee as active for any week', () => {
    expect(isEmployeeActiveForWeek(emp({ is_active: true }), '2026-11-30')).toBe(true);
  });

  it('keeps a terminated-and-deactivated employee active for the week containing their last day', () => {
    const terminated = emp({ is_active: false, termination_date: '2026-11-25' });
    expect(isEmployeeActiveForWeek(terminated, '2026-11-23')).toBe(true);
  });

  it('excludes a terminated-and-deactivated employee from a week after their last day', () => {
    const terminated = emp({ is_active: false, termination_date: '2026-11-25' });
    expect(isEmployeeActiveForWeek(terminated, '2026-11-30')).toBe(false);
  });

  // Regression: Reactivate (toggleEmployeeActive) used to only flip
  // is_active back to true, leaving a stale termination_date in place. A
  // plain is_active-OR-covered check would include this row for every
  // future week on the client while the server's unconditional cap still
  // excludes it — a mismatch that showed up as a permanently stuck "Save
  // and refresh this week" approval error no refresh could fix. Reactivate
  // now also clears termination_date, but the predicate itself must still
  // treat a stale date as authoritative in case one is ever reintroduced.
  it('excludes a reactivated (is_active: true) employee from a week after a still-set termination date', () => {
    const staleDate = emp({ is_active: true, termination_date: '2026-11-25' });
    expect(isEmployeeActiveForWeek(staleDate, '2026-11-30')).toBe(false);
  });

  it('excludes an old-style deactivated employee with no termination date, same as isEmployeeActive', () => {
    expect(isEmployeeActiveForWeek(emp({ is_active: false }), '2026-11-23')).toBe(false);
  });
});
