import { describe, it, expect } from 'vitest';
import {
  buildHistoricalGroupHtml,
  buildHistoricalIndividualHtml,
} from '../../client/src/components/tip-payout/export-helpers';
import { TipEmployee } from '../../client/src/components/tip-payout/types';

// Regression coverage for a real bug: an employee with tip_eligible === false
// (e.g. Ava) still had her hours counted in the rate divisor and still showed
// up with a nonzero payout in historical exports, even though the live
// weekly payout page correctly excludes her. This diluted every actually
// tip-eligible employee's rightful share, not just mis-attributed money to
// the ineligible employee.

function employee(id: string, name: string, tipEligible: boolean | null): TipEmployee {
  return { id, tenant_id: 't1', name, is_active: true, tip_eligible: tipEligible };
}

const eligible = employee('emp-1', 'Seth', true);
const ineligible = employee('emp-2', 'Ava', false);

const weeklyData = [{ week_key: '2026-09-21', cash_tips: 100, cc_tips: 0 }];

function hoursRow(emp: TipEmployee, hours: number, weekKey = '2026-09-21') {
  return { week_key: weekKey, hours, tip_employees: { id: emp.id, name: emp.name } };
}

describe('buildHistoricalGroupHtml — tip-eligibility filtering', () => {
  it('excludes a tip-ineligible employee from the rate divisor and the payout table', () => {
    const hoursData = [hoursRow(eligible, 10), hoursRow(ineligible, 5)];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      allEmployees: [eligible, ineligible],
    });

    // Rate should be computed over Seth's 10h only (pool $100 / 10h = $10/hr),
    // not diluted by Ava's 5h (which would give $100/15h = $6.67/hr).
    expect(html).toContain('$10.00');
    expect(html).not.toContain('Ava');
    expect(html).toContain('Seth');
    // Grand total payout should be the full $100 pool, all attributed to Seth.
    expect(html).toContain('$100.00');
  });

  it('still includes an employee with tip_eligible left null (treated as eligible)', () => {
    const nullEligible = employee('emp-3', 'Zoe', null);
    const hoursData = [hoursRow(nullEligible, 10)];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      allEmployees: [nullEligible],
    });
    expect(html).toContain('Zoe');
    expect(html).toContain('$100.00');
  });
});

describe('buildHistoricalIndividualHtml — tip-eligibility filtering', () => {
  it("does not let an ineligible coworker's hours dilute the displayed rate", () => {
    const hoursData = [hoursRow(eligible, 10), hoursRow(ineligible, 5)];
    const html = buildHistoricalIndividualHtml({
      employeeName: 'Seth',
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      employeeId: eligible.id,
      allEmployees: [eligible, ineligible],
    });

    expect(html).toContain('$10.00'); // rate: $100 / 10h, not /15h
    expect(html).toContain('$100.00'); // Seth's full payout
  });

  it('shows a $0 payout when the selected employee is themselves tip-ineligible', () => {
    // The employee selector offers every employee, eligible or not, so a
    // manager can select Ava directly and must still see $0 — never a
    // payout computed from the (now-correct, undiluted) team rate.
    const hoursData = [hoursRow(eligible, 10), hoursRow(ineligible, 5)];
    const html = buildHistoricalIndividualHtml({
      employeeName: 'Ava',
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      employeeId: ineligible.id,
      allEmployees: [eligible, ineligible],
    });

    expect(html).toContain('$0.00');
    // Without the fix this would be 5h * ($100/10h rate) = $50.00.
    expect(html).not.toContain('$50.00');
  });

  it("still shows the ineligible employee's own worked hours on their individual report", () => {
    // Regression: hours were being dropped from the period entirely before
    // the per-employee lookup, so Ava's own report showed 0.00 hours worked
    // instead of her real 5h (with the correct $0 payout).
    const hoursData = [hoursRow(eligible, 10), hoursRow(ineligible, 5)];
    const html = buildHistoricalIndividualHtml({
      employeeName: 'Ava',
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      employeeId: ineligible.id,
      allEmployees: [eligible, ineligible],
    });
    expect(html).toContain('5.00');
    expect(html).not.toMatch(/0\.00 hours worked/);
  });
});

describe('special event payouts merged into the historical report', () => {
  const event = { id: 'event-1', name: 'Holiday Market', event_date: '2026-09-25', cash_tips: 50, cc_tips: 0 };

  function eventHoursRow(emp: TipEmployee, hours: number, eventId = event.id) {
    return { event_id: eventId, hours, tip_employees: { id: emp.id, name: emp.name } };
  }

  it('adds a special event payout into the same employee total as their weekly payout', () => {
    const hoursData = [hoursRow(eligible, 10)];
    const specialEventHours = [eventHoursRow(eligible, 5)];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      allEmployees: [eligible],
      specialEvents: [event],
      specialEventHours,
    });

    // Weekly: $100 pool / 10h = $100 to Seth. Event: $50 pool / 5h = $50 to
    // Seth (sole worker). Merged employee-summary total must be $150, not
    // two separate $100/$50 rows with no combined total.
    expect(html).toContain('$150.00');
    expect(html).toContain('Holiday Market');
  });

  it("pays a special event worker even when they're marked tip_eligible: false, unlike the weekly pool", () => {
    const specialEventHours = [eventHoursRow(ineligible, 5)];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData: [],
      hoursData: [],
      allEmployees: [ineligible],
      specialEvents: [event],
      specialEventHours,
    });
    // Whole $50 event pool goes to Ava -- not zeroed the way her weekly
    // hours would be, since a logged event-hours row is itself the
    // "worked it, gets paid" signal (see server/routes/specialEvents.ts).
    expect(html).toContain('Ava');
    expect(html).toContain('$50.00');
  });

  it('individual report also merges a special event payout into the same employee total', () => {
    const hoursData = [hoursRow(eligible, 10)];
    const specialEventHours = [eventHoursRow(eligible, 5)];
    const html = buildHistoricalIndividualHtml({
      employeeName: 'Seth',
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData,
      hoursData,
      employeeId: eligible.id,
      allEmployees: [eligible],
      specialEvents: [event],
      specialEventHours,
    });
    expect(html).toContain('$150.00');
    expect(html).toContain('Holiday Market');
  });

  it("uses the server's approved rounding-remainder payouts instead of recomputing hours*rate", () => {
    // $100 split evenly three ways doesn't divide into cents: the server
    // assigns the remainder to the first employee (33.34/33.33/33.33),
    // which a plain hours*rate recompute here would NOT reproduce
    // (33.33/33.33/33.33, short a cent) -- see POST /api/special-events/approve.
    const unevenEvent = { ...event, cash_tips: 100, cc_tips: 0 };
    const alice = employee('emp-a', 'Alice', true);
    const bob = employee('emp-b', 'Bob', true);
    const cara = employee('emp-c', 'Cara', true);
    const specialEventHours = [
      eventHoursRow(alice, 1, unevenEvent.id),
      eventHoursRow(bob, 1, unevenEvent.id),
      eventHoursRow(cara, 1, unevenEvent.id),
    ];
    const specialEventApprovals = [
      {
        event_id: unevenEvent.id,
        status: 'approved',
        employee_payouts: [
          { employee_id: alice.id, payout: 33.34 },
          { employee_id: bob.id, payout: 33.33 },
          { employee_id: cara.id, payout: 33.33 },
        ],
      },
    ];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData: [],
      hoursData: [],
      allEmployees: [alice, bob, cara],
      specialEvents: [unevenEvent],
      specialEventHours,
      specialEventApprovals,
    });
    expect(html).toContain('$33.34');
    // Grand total must be the full $100.00 pool, not $99.99 from three
    // identical $33.33 recomputed shares.
    expect(html).toContain('$100.00');
    expect(html).not.toContain('$99.99');
  });

  it('falls back to a live recompute for an event with no approval yet', () => {
    const specialEventHours = [eventHoursRow(eligible, 5)];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '10/4/2026',
      weeklyData: [],
      hoursData: [],
      allEmployees: [eligible],
      specialEvents: [event],
      specialEventHours,
      specialEventApprovals: [],
    });
    expect(html).toContain('$50.00');
  });
});

describe('cash_tips/cc_tips numeric-string safety', () => {
  // tip_weekly_data.cash_tips/cc_tips are Postgres numeric columns, which come
  // back from the DB as strings (same reason the Gusto export already wraps
  // them in Number()). `"100.00" + 96.5` would silently string-concatenate
  // into "100.0096.5" instead of adding to 196.5 — this must not happen.
  const stringyWeek = { week_key: '2026-09-21', cash_tips: '100.00', cc_tips: '100.00' };

  it('buildHistoricalGroupHtml adds string-typed cash_tips/cc_tips numerically, not by concatenation', () => {
    const hoursData = [hoursRow(eligible, 10)];
    const html = buildHistoricalGroupHtml({
      startRange: '9/21/2026',
      endRange: '9/27/2026',
      weeklyData: [stringyWeek],
      hoursData,
      allEmployees: [eligible],
    });
    // pool = 100 + 100*0.965 = 196.50; rate = 196.50 / 10 = 19.65/hr
    expect(html).toContain('$19.65');
    expect(html).toContain('$196.50');
    expect(html).not.toMatch(/\$NaN/);
  });

  it('buildHistoricalIndividualHtml adds string-typed cash_tips/cc_tips numerically, not by concatenation', () => {
    const hoursData = [hoursRow(eligible, 10)];
    const html = buildHistoricalIndividualHtml({
      employeeName: 'Seth',
      startRange: '9/21/2026',
      endRange: '9/27/2026',
      weeklyData: [stringyWeek],
      hoursData,
      employeeId: eligible.id,
      allEmployees: [eligible],
    });
    expect(html).toContain('$19.65');
    expect(html).toContain('$196.50');
    expect(html).not.toMatch(/\$NaN/);
  });
});
