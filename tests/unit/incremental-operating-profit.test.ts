import { describe, expect, it } from 'vitest';
import {
  yearOverYearPeriods,
  parseOperatingTotals,
  compareOperatingProfit,
} from '../../shared/incrementalOperatingProfit';

const periods = yearOverYearPeriods('2026-12-27');
function report(period = periods.current, revenue = '516000', profit = '106000') {
  return {
    Header: {
      ReportName: 'ProfitAndLoss',
      StartPeriod: period.startDate,
      EndPeriod: period.endDate,
      ReportBasis: 'Cash',
      Currency: 'USD',
      Option: [{ Name: 'NoReportData', Value: 'false' }],
    },
    Columns: { Column: [{}, {}] },
    Rows: {
      Row: [
        {
          group: 'Income',
          Summary: { ColData: [{ value: 'Total Income' }, { value: revenue }] },
          Rows: { Row: [{ type: 'Data', ColData: [{ value: 'Sales' }, { value: revenue }] }] },
        },
        { group: 'NetOperatingIncome', Summary: { ColData: [{ value: 'Net Operating Income' }, { value: profit }] } },
        { group: 'NetIncome', Summary: { ColData: [{ value: 'Net Income' }, { value: '1' }] } },
      ],
    },
  };
}

describe('actual incremental operating profit', () => {
  it('matches calendar YTD dates and clamps leap day', () => {
    expect(periods.prior).toEqual({ startDate: '2025-01-01', endDate: '2025-12-27' });
    expect(yearOverYearPeriods('2024-02-29').prior.endDate).toBe('2023-02-28');
    for (const value of ['2026-02-30', '2026-13-01', undefined, ['2026-01-01']]) {
      expect(() => yearOverYearPeriods(value)).toThrow();
    }
  });
  it('uses operating profit, not net income or nested subtotals', () => {
    const current = parseOperatingTotals(report(), periods.current);
    const prior = parseOperatingTotals(report(periods.prior, '400000', '40000'), periods.prior);
    expect(compareOperatingProfit(current, prior)).toMatchObject({
      revenueChange: 116000,
      operatingProfitChange: 66000,
      revenueGrowthPercent: 29,
      incrementalOperatingMarginPercent: 56.9,
    });
  });
  it('preserves losses and negative incremental margins', () => {
    const current = parseOperatingTotals(report(periods.current, '516000', '-10000'), periods.current);
    const prior = parseOperatingTotals(report(periods.prior, '400000', '40000'), periods.prior);
    expect(compareOperatingProfit(current, prior).incrementalOperatingMarginPercent).toBe(-43.1);
  });
  it('suppresses incremental margin for flat or declining revenue', () => {
    const prior = parseOperatingTotals(report(periods.prior), periods.prior);
    for (const revenue of ['516000', '400000']) {
      expect(
        compareOperatingProfit(parseOperatingTotals(report(periods.current, revenue), periods.current), prior)
          .incrementalOperatingMarginPercent
      ).toBeNull();
    }
  });
  it('fails closed on missing, no-data or malformed report totals and periods', () => {
    expect(() => parseOperatingTotals(report(periods.prior), periods.current)).toThrow();
    const missing = report();
    missing.Rows.Row.pop();
    missing.Rows.Row.pop();
    expect(() => parseOperatingTotals(missing, periods.current)).toThrow();
    const empty = report();
    empty.Header.Option[0].Value = 'true';
    expect(() => parseOperatingTotals(empty, periods.current)).toThrow();
    expect(() => parseOperatingTotals(report(periods.current, 'abc'), periods.current)).toThrow();
  });
  it('rejects comparisons across currencies or accounting methods', () => {
    const current = parseOperatingTotals(report(), periods.current);
    expect(() => compareOperatingProfit(current, { ...current, basis: 'Accrual' })).toThrow();
    expect(() => compareOperatingProfit(current, { ...current, currency: 'CAD' })).toThrow();
  });
});
