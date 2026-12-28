import { describe, expect, it } from 'vitest';
import { precedingRange, reportRange } from '../../client/src/pages/cash-deposit/report-period';

describe('cash report periods', () => {
  it('handles a Monday at a quarter and year boundary', () => {
    expect(reportRange('last-week', '2026-12-28')).toEqual({ start: '2026-12-21', end: '2026-12-27' });
    expect(reportRange('last-quarter', '2027-01-01')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(precedingRange({ start: '2026-12-01', end: '2026-12-31' })).toEqual({
      start: '2026-10-31',
      end: '2026-11-30',
    });
    expect(reportRange('last-month', '2024-03-01')).toEqual({ start: '2024-02-01', end: '2024-02-29' });
    expect(reportRange('q1', '2026-12-28')).toEqual({ start: '2026-01-01', end: '2026-03-31' });
    expect(reportRange('q4', '2026-12-28')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
  });
});
