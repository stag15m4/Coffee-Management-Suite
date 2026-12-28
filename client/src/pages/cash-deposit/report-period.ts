export type ReportPeriod =
  | 'year'
  | 'this-week'
  | 'last-week'
  | 'this-month'
  | 'last-month'
  | 'this-quarter'
  | 'last-quarter'
  | 'q1'
  | 'q2'
  | 'q3'
  | 'q4'
  | 'last-7'
  | 'last-30'
  | 'custom';

export type DateRange = { start: string; end: string };
const day = (date: Date) => date.toISOString().slice(0, 10);
const date = (value: string) => new Date(`${value}T12:00:00Z`);
const add = (value: string, days: number) => {
  const d = date(value);
  d.setUTCDate(d.getUTCDate() + days);
  return day(d);
};
export const shiftReportDate = add;
export const daysBetween = (start: string, end: string) =>
  Math.round((date(end).getTime() - date(start).getTime()) / 86_400_000) + 1;

export function reportRange(period: ReportPeriod, today: string): DateRange {
  const d = date(today);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const first = day(new Date(Date.UTC(year, month, 1)));
  const monday = add(today, -((d.getUTCDay() + 6) % 7));
  const quarterStart = day(new Date(Date.UTC(year, Math.floor(month / 3) * 3, 1)));
  switch (period) {
    case 'this-week':
      return { start: monday, end: add(monday, 6) };
    case 'last-week':
      return { start: add(monday, -7), end: add(monday, -1) };
    case 'this-month':
      return { start: first, end: day(new Date(Date.UTC(year, month + 1, 0))) };
    case 'last-month':
      return { start: day(new Date(Date.UTC(year, month - 1, 1))), end: add(first, -1) };
    case 'this-quarter':
      return { start: quarterStart, end: day(new Date(Date.UTC(year, Math.floor(month / 3) * 3 + 3, 0))) };
    case 'last-quarter':
      return { start: day(new Date(Date.UTC(year, Math.floor(month / 3) * 3 - 3, 1))), end: add(quarterStart, -1) };
    case 'q1':
    case 'q2':
    case 'q3':
    case 'q4': {
      const quarter = Number(period[1]) - 1;
      return {
        start: day(new Date(Date.UTC(year, quarter * 3, 1))),
        end: day(new Date(Date.UTC(year, quarter * 3 + 3, 0))),
      };
    }
    case 'last-7':
      return { start: add(today, -6), end: today };
    case 'last-30':
      return { start: add(today, -29), end: today };
    case 'year':
      return { start: `${year}-01-01`, end: `${year}-12-31` };
    case 'custom':
      return { start: today, end: today };
  }
}
export function precedingRange(range: DateRange): DateRange {
  const length = daysBetween(range.start, range.end);
  return { start: add(range.start, -length), end: add(range.start, -1) };
}
