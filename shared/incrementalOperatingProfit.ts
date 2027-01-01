// Actual operating results, not budget amounts or cash-account movements.
export interface ProfitPeriod {
  startDate: string;
  endDate: string;
}

export interface ProfitTotals {
  revenue: number;
  operatingProfit: number;
  basis: 'Cash' | 'Accrual';
  currency: string;
}

export function yearOverYearPeriods(asOf: unknown): { current: ProfitPeriod; prior: ProfitPeriod } {
  if (typeof asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new Error('as_of must be a real YYYY-MM-DD date.');
  }
  const [year, month, day] = asOf.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1901 || date.toISOString().slice(0, 10) !== asOf) {
    throw new Error('as_of must be a real YYYY-MM-DD date.');
  }
  const priorDay = Math.min(day, new Date(Date.UTC(year - 1, month, 0)).getUTCDate());
  const priorEnd = `${year - 1}-${String(month).padStart(2, '0')}-${String(priorDay).padStart(2, '0')}`;
  return {
    current: { startDate: `${year}-01-01`, endDate: asOf },
    prior: { startDate: `${year - 1}-01-01`, endDate: priorEnd },
  };
}

/** QBO's top-level section summaries are already signed, account-inclusive totals.
 * Do not use the monthly budget import: it loses signs and unmatched accounts.
 * Fail closed on missing report data instead of guessing that it means zero. */
export function parseOperatingTotals(report: any, period: ProfitPeriod): ProfitTotals {
  const header = report?.Header;
  if (
    header?.ReportName !== 'ProfitAndLoss' ||
    header.StartPeriod !== period.startDate ||
    header.EndPeriod !== period.endDate ||
    !['Cash', 'Accrual'].includes(header.ReportBasis) ||
    typeof header.Currency !== 'string' ||
    !header.Currency ||
    header.Option?.some((o: any) => o.Name === 'NoReportData' && String(o.Value).toLowerCase() === 'true')
  ) {
    throw new Error('QuickBooks did not return a complete P&L for the requested period.');
  }
  if (report.Columns?.Column?.length !== 2 || !Array.isArray(report.Rows?.Row)) {
    throw new Error('QuickBooks did not return a total-only P&L.');
  }
  function total(group: string): number {
    const rows = report.Rows.Row.filter((row: any) => row.group === group);
    const raw = rows.length === 1 ? rows[0].Summary?.ColData?.[1]?.value : undefined;
    if (typeof raw !== 'string' || !/^-?\d+(\.\d+)?$/.test(raw.trim())) {
      throw new Error(`QuickBooks P&L is missing a valid ${group} total.`);
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error('QuickBooks returned an invalid amount.');
    return value;
  }
  return {
    revenue: total('Income'),
    operatingProfit: total('NetOperatingIncome'),
    basis: header.ReportBasis,
    currency: header.Currency,
  };
}

const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function compareOperatingProfit(current: ProfitTotals, prior: ProfitTotals) {
  if (current.basis !== prior.basis || current.currency !== prior.currency) {
    throw new Error('QuickBooks reports use different accounting bases or currencies.');
  }
  const revenueChange = round(current.revenue - prior.revenue);
  const operatingProfitChange = round(current.operatingProfit - prior.operatingProfit);
  return {
    current,
    prior,
    revenueChange,
    operatingProfitChange,
    revenueGrowthPercent: prior.revenue > 0 ? round((revenueChange / prior.revenue) * 100) : null,
    incrementalOperatingMarginPercent: revenueChange > 0 ? round((operatingProfitChange / revenueChange) * 100) : null,
    marginUnavailableReason:
      revenueChange <= 0 ? 'Revenue did not increase; incremental margin is not applicable.' : null,
  };
}

export type IncrementalProfitReport = ReturnType<typeof compareOperatingProfit> & {
  periods: ReturnType<typeof yearOverYearPeriods>;
  source: 'quickbooks_profit_and_loss';
  retrievedAt: string;
};
