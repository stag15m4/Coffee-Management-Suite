import { Card, CardContent } from '@/components/ui/card';
import { colors } from '@/lib/colors';
import { formatCurrency } from './deposit-utils';
import { SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';

interface DepositSummaryProps {
  daysRecorded: number;
  totalGross: number;
  avgDailyRevenue: number;
  excludedCount: number;
  totalDeposits: number;
  totalVariance: number;
  comparisonGross?: number | null;
  comparisonAverage?: number | null;
  comparisonDays?: number;
  comparisonLabel?: string;
  forecastGross?: number | null;
  recentPace?: { gross: number; days: number; priorGross: number; priorDays: number } | null;
  reportLabel: string;
  comparisonOpen: boolean;
  onTunePeriods: () => void;
  controls?: ReactNode;
}

const pctChange = (value: number, baseline: number) =>
  baseline > 0 ? `${(value / baseline - 1) * 100 >= 0 ? '+' : ''}${((value / baseline - 1) * 100).toFixed(1)}%` : '—';

export function DepositSummary({
  daysRecorded,
  totalGross,
  avgDailyRevenue,
  excludedCount,
  totalDeposits,
  totalVariance,
  comparisonGross,
  comparisonAverage,
  comparisonDays,
  comparisonLabel,
  forecastGross,
  recentPace,
  reportLabel,
  comparisonOpen,
  onTunePeriods,
  controls,
}: DepositSummaryProps) {
  const recentAverage = recentPace?.days ? recentPace.gross / recentPace.days : null;
  const priorAverage = recentPace?.priorDays ? recentPace.priorGross / recentPace.priorDays : null;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Recorded days</div>
            <div className="text-2xl font-bold" data-testid="text-days-recorded">
              {daysRecorded}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Gross revenue</div>
            <div className="text-2xl font-bold text-primary" data-testid="text-total-gross">
              {formatCurrency(totalGross)}
            </div>
          </CardContent>
        </Card>
        <Card className="transition-colors hover:border-amber-500 focus-within:ring-2 focus-within:ring-amber-500">
          <CardContent className="p-0 h-full">
            <button
              type="button"
              onClick={onTunePeriods}
              aria-label="Adjust reporting and comparison periods"
              aria-expanded={comparisonOpen}
              aria-controls="cash-report-period-controls"
              className="w-full h-full text-left px-6 py-6 cursor-pointer"
              style={{ color: colors.brown }}
            >
              <div className="flex items-start justify-between gap-2 text-sm text-muted-foreground">
                <span>Average daily revenue</span>
                <SlidersHorizontal aria-hidden="true" className="w-4 h-4 shrink-0" />
              </div>
              <div className="text-2xl font-bold" style={{ color: colors.gold }} data-testid="text-avg-daily">
                {formatCurrency(avgDailyRevenue)}
              </div>
            </button>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Cash deposits</div>
            <div className="text-2xl font-bold" data-testid="text-total-deposits">
              {formatCurrency(totalDeposits)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Deposit variance</div>
            <div
              className={`text-2xl font-bold ${Math.abs(totalVariance) < 1 ? 'text-green-600' : 'text-red-600'}`}
              data-testid="text-total-variance"
            >
              {formatCurrency(totalVariance)}
            </div>
          </CardContent>
        </Card>
      </div>

      {controls}
      <Card style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}>
        <CardContent className="p-4 md:p-5 space-y-4">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="font-semibold" style={{ color: colors.brown }}>
              Revenue performance
            </h3>
            <span className="text-xs" style={{ color: colors.brownLight }}>
              {reportLabel}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead className="text-xs border-b" style={{ color: colors.brownLight, borderColor: colors.creamDark }}>
                <tr>
                  <th className="text-left font-medium py-2">Metric</th>
                  <th className="text-right font-medium py-2">Reporting period</th>
                  <th className="text-right font-medium py-2">{comparisonLabel || 'Comparison'}</th>
                  <th className="text-right font-medium py-2">Change</th>
                </tr>
              </thead>
              <tbody style={{ color: colors.brown }}>
                <tr className="border-b" style={{ borderColor: colors.creamDark }}>
                  <td className="py-2.5">Average daily revenue</td>
                  <td className="text-right font-semibold">{formatCurrency(avgDailyRevenue)}</td>
                  <td className="text-right">
                    {comparisonAverage != null && comparisonDays ? formatCurrency(comparisonAverage) : '—'}
                  </td>
                  <td className="text-right font-medium">
                    {comparisonAverage ? pctChange(avgDailyRevenue, comparisonAverage) : '—'}
                  </td>
                </tr>
                <tr className="border-b" style={{ borderColor: colors.creamDark }}>
                  <td className="py-2.5">Gross revenue</td>
                  <td className="text-right">{formatCurrency(totalGross)}</td>
                  <td className="text-right">{comparisonGross != null ? formatCurrency(comparisonGross) : '—'}</td>
                  <td className="text-right">—</td>
                </tr>
                <tr>
                  <td className="py-2.5">Recorded days</td>
                  <td className="text-right">{daysRecorded}</td>
                  <td className="text-right">{comparisonDays ?? '—'}</td>
                  <td className="text-right">—</td>
                </tr>
              </tbody>
            </table>
          </div>
          {(recentAverage != null || forecastGross != null) && (
            <div className="grid gap-3 sm:grid-cols-2 border-t pt-4" style={{ borderColor: colors.creamDark }}>
              {recentAverage != null && (
                <div>
                  <div className="text-xs" style={{ color: colors.brownLight }}>
                    Trailing 30-day average
                  </div>
                  <div className="text-lg font-semibold" style={{ color: colors.brown }}>
                    {formatCurrency(recentAverage)} <span className="text-xs font-normal">per recorded day</span>
                  </div>
                  <div className="text-xs" style={{ color: colors.brownLight }}>
                    {recentPace?.days} recorded days
                    {priorAverage ? ` · ${pctChange(recentAverage, priorAverage)} vs prior 30 days` : ''}
                  </div>
                </div>
              )}
              {forecastGross != null && (
                <div>
                  <div className="text-xs" style={{ color: colors.brownLight }}>
                    Projected period gross revenue
                  </div>
                  <div className="text-lg font-semibold" style={{ color: colors.brown }}>
                    {formatCurrency(forecastGross)}
                  </div>
                  <div className="text-xs" style={{ color: colors.brownLight }}>
                    Based on trailing 30-day revenue; projection, not booked sales.
                  </div>
                </div>
              )}
            </div>
          )}
          {excludedCount > 0 && (
            <div className="text-xs" style={{ color: colors.brownLight }}>
              {excludedCount} excluded {excludedCount === 1 ? 'day' : 'days'} omitted from the reporting-period average.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
