import { Card, CardContent } from '@/components/ui/card';
import { colors } from '@/lib/colors';
import { formatCurrency } from './deposit-utils';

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
  forecastCoverage?: number;
  recentPace?: { gross: number; days: number; priorGross: number; priorDays: number } | null;
  showAnnualComparison?: boolean;
  onTunePeriods?: () => void;
}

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
  forecastCoverage,
  recentPace,
  showAnnualComparison,
  onTunePeriods,
}: DepositSummaryProps) {
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Days Recorded</div>
            <div className="text-2xl font-bold" data-testid="text-days-recorded">
              {daysRecorded}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Total Gross Revenue</div>
            <div className="text-2xl font-bold text-primary" data-testid="text-total-gross">
              {formatCurrency(totalGross)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Selected period daily average</div>
            <div className="text-2xl font-bold" style={{ color: colors.gold }} data-testid="text-avg-daily">
              {formatCurrency(avgDailyRevenue)}
            </div>
            {excludedCount > 0 && (
              <div className="text-xs mt-1" style={{ color: colors.brownLight }}>
                {excludedCount} outlier{excludedCount > 1 ? 's' : ''} excluded
              </div>
            )}
            {onTunePeriods && (
              <button
                type="button"
                onClick={onTunePeriods}
                className="text-xs underline mt-2"
                style={{ color: colors.brown }}
              >
                Tune periods & compare
              </button>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Total Deposits</div>
            <div className="text-2xl font-bold" data-testid="text-total-deposits">
              {formatCurrency(totalDeposits)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="text-sm text-muted-foreground">Total Variance</div>
            <div
              className={`text-2xl font-bold ${Math.abs(totalVariance) < 1 ? 'text-green-600' : 'text-red-600'}`}
              data-testid="text-total-variance"
            >
              {formatCurrency(totalVariance)}
            </div>
          </CardContent>
        </Card>
      </div>
      {recentPace && recentPace.days > 0 && (
        <Card>
          <CardContent className="pt-4 pb-4">
            <div className="text-sm text-muted-foreground">Recent pace · last 30 completed days</div>
            <div className="text-xl font-bold" style={{ color: colors.gold }}>
              {formatCurrency(recentPace.gross / recentPace.days)} per recorded day
            </div>
            <div className="text-sm" style={{ color: colors.brownLight }}>
              {formatCurrency(recentPace.gross)} gross across {recentPace.days} recorded days
              {showAnnualComparison && avgDailyRevenue > 0 && (
                <>
                  {' '}
                  · {((recentPace.gross / recentPace.days / avgDailyRevenue - 1) * 100).toFixed(1)}% versus the year’s
                  daily average
                </>
              )}
              {recentPace.priorDays > 0 && recentPace.priorGross > 0 && (
                <>
                  {' '}
                  ·{' '}
                  {(
                    (recentPace.gross / recentPace.days / (recentPace.priorGross / recentPace.priorDays) - 1) *
                    100
                  ).toFixed(1)}
                  % daily pace versus the preceding 30 days
                </>
              )}
            </div>
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap gap-3 text-sm" style={{ color: colors.brownLight }}>
        {comparisonAverage != null && comparisonDays && comparisonDays > 0 && (
          <span>
            {comparisonLabel || 'Comparison period'} daily average: <strong>{formatCurrency(comparisonAverage)}</strong>{' '}
            · {comparisonDays} recorded days
            {comparisonAverage > 0 && (
              <> · {((avgDailyRevenue / comparisonAverage - 1) * 100).toFixed(1)}% change in daily average</>
            )}
          </span>
        )}
        {comparisonGross != null && (
          <span>
            {comparisonLabel || 'Comparison period'} gross: {formatCurrency(comparisonGross)}
          </span>
        )}
        {forecastGross != null && (
          <span>
            Projected period gross: <strong style={{ color: colors.brown }}>{formatCurrency(forecastGross)}</strong> ·{' '}
            {forecastCoverage}% of the recent 30 days recorded. Recent 30-day calendar pace for remaining days; estimate
            only.
          </span>
        )}
      </div>
    </>
  );
}
