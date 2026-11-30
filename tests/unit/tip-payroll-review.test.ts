import { describe, expect, it, vi } from 'vitest';
vi.mock('../../client/src/lib/supabase-queries', () => ({ supabase: {} }));
import {
  sumApprovedTipPayouts,
  sumApprovedSpecialEventPayouts,
} from '../../client/src/components/time-clock/gusto-export';

const week = { week_key: '2026-09-28', cash_tips: '20', cc_tips: '80' };
const id = 'roster-a';
const account = 'account-a';
const params = {
  weeks: [week],
  approvals: [{ week_key: week.week_key, status: 'approved', employee_payouts: [{ employee_id: id, payout: 97.2 }] }],
  roster: [{ id, user_profile_id: account }],
  periodStart: '2026-09-28',
  periodEnd: '2026-10-11',
  employeeIds: new Set([account]),
};

describe('payroll tip review identity', () => {
  it('carries the approved amount by account link', () => {
    expect(sumApprovedTipPayouts(params).get(account)).toBe(97.2);
  });
  it('rejects stale approval and an unlinked roster person', () => {
    expect(() =>
      sumApprovedTipPayouts({ ...params, approvals: [{ ...params.approvals[0], status: 'rejected' }] })
    ).toThrow('needs manager approval');
    expect(() => sumApprovedTipPayouts({ ...params, roster: [{ id, user_profile_id: null }] })).toThrow(
      'without a linked timesheet account'
    );
  });
  it('rejects a tip week that extends beyond the selected pay period', () => {
    expect(() => sumApprovedTipPayouts({ ...params, periodEnd: '2026-09-30' })).toThrow('crosses the pay period');
  });
});

describe('payroll special-event payout merge', () => {
  const event = { id: 'event-a', event_date: '2026-10-03', cash_tips: '26.95', cc_tips: '194.27' };
  const eventParams = {
    events: [event],
    approvals: [{ event_id: event.id, status: 'approved', employee_payouts: [{ employee_id: id, payout: 150 }] }],
    roster: [{ id, user_profile_id: account }],
    employeeIds: new Set([account]),
  };

  it('carries an approved special event payout by the same account link', () => {
    expect(sumApprovedSpecialEventPayouts(eventParams).get(account)).toBe(150);
  });

  it('rejects an event with tips entered but no approval, and one with no linked account', () => {
    expect(() =>
      sumApprovedSpecialEventPayouts({
        ...eventParams,
        approvals: [{ ...eventParams.approvals[0], status: 'pending' }],
      })
    ).toThrow('needs manager approval');
    expect(() => sumApprovedSpecialEventPayouts({ ...eventParams, roster: [{ id, user_profile_id: null }] })).toThrow(
      'without a linked timesheet account'
    );
  });

  it('skips an event with no tips entered without requiring approval', () => {
    const empty = { ...event, cash_tips: '0', cc_tips: '0' };
    expect(sumApprovedSpecialEventPayouts({ ...eventParams, events: [empty], approvals: [] }).size).toBe(0);
  });

  it('merges a weekly payout and a special event payout for the same account into one total', () => {
    const weeklyMap = sumApprovedTipPayouts(params);
    const eventMap = sumApprovedSpecialEventPayouts(eventParams);
    const merged = new Map(weeklyMap);
    for (const [acct, amount] of eventMap) merged.set(acct, (merged.get(acct) ?? 0) + amount);
    expect(merged.get(account)).toBe(97.2 + 150);
  });
});
