# Incremental operating profit — Alfred / CMS

Read-only endpoint in CMS: `GET /api/alfred/incremental-operating-profit?as_of=YYYY-MM-DD&tenant_id=<authorized tenant UUID>`.
Send the configured CMS `X-Alfred-Token`. Omit tenant_id only if exactly one tenant is allowlisted.
Never guess a tenant or expand the allowlist. The response contains actual QuickBooks report
totals (not Square revenue, budget values, or overhead projections).

Use the requested as_of date, normally today for year-to-date, December 31 for a completed calendar year.
The prior period ends on the equivalent date one year earlier (Feb 29 clamps to Feb 28).
Show both period dates, basis and currency. For the current period, the books may not yet be closed.
Results are tenant/company-wide for the connected QuickBooks realm; do not present as location-specific if that realm covers several locations.

Response keys:

- `current`, `prior`: revenue, operatingProfit, basis, currency.
- `revenueChange`, `operatingProfitChange`: signed dollar differences.
- `revenueGrowthPercent`: null if prior revenue is nonpositive.
- `incrementalOperatingMarginPercent`: operatingProfitChange / revenueChange × 100,
  null if revenue is flat or declining; use marginUnavailableReason when null.
- `periods`: exact dates, `source`, `retrievedAt`, `tenant_id`, `message`.

Operating profit is QuickBooks Net Operating Income. Owner distributions, loan principal and
internal bank transfers should be balance-sheet activity and not affect this metric. W-2 wages
and operating payroll costs remain expenses. Classification errors in QuickBooks can affect the
result; do not certify the books or treat profit as available cash or a recommended distribution.
Do not substitute Net Income, estimated figures, or zero for missing data.
401 = missing/invalid service token; 403 = unauthorized tenant; 400 = invalid date or missing tenant;
502 = QuickBooks data unavailable or incomplete. These errors have readable JSON message fields.
No propose/confirm is needed because this is a GET and does not change business records.

CMS UI: Financial Budget → Actuals, selected calendar year. Current year uses today's date,
completed years use Dec 31; no future-year estimate. Uses same service calculation as Alfred.
