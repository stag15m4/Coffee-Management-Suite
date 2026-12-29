# Supervisor / Lead permissions audit

Scope: repository source and migrations as of PR #79. This is not an audit of
the deployed Supabase catalog or Coffee on Broad's saved tenant-role settings.
This navigation PR intentionally changes no user's role, permission flags,
subscription, database policies, or backend authorization.

## Existing access versus recommended delegation

CMS's "lead" role is the supervisor-level role. Module entry is determined by
`AuthContext.canAccessModule` (tenant entitlement + registry minimum role).
The owner can rename roles and edit flags under Settings → Role Settings, but
those flags are not a comprehensive authorization system.

| Area                                     | Current lead access in source (when module enabled)                                                                         | Recommended lead access                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Dashboard / My Team                      | Staff dashboard and directory                                                                                               | Keep; add shift-only overview later                                                                                      |
| Machines                                 | Employee module; manager-only team-wide task view                                                                           | Assigned maintenance and issue reporting; allow lead to assign/close routine maintenance via a separate permission       |
| Personnel / Schedule                     | Lead default `manage_shifts` true; shift RLS permits leads to create/update, manager to delete                              | Team schedule read; configurable edit; manager-only deletion                                                             |
| Personnel / Time Off                     | Lead default approval true; migration 156 permits lead+ to read team requests; lead RLS permits updates                     | Team request queue, preferably limited to dates/status; explicit approval opt-in                                         |
| Personnel / Time Clock                   | Staff self-service; migration 156 limits team entries to managers; manager role also required for correction approval       | Team on-duty status and hours read-only, without payroll export or edits                                                 |
| Tip Payouts                              | Lead module entry and calculation; approval endpoint requires manager/owner; personal payout card is separately self-scoped | Own published tips; consider explicitly delegated preparation only. Never grant approval by default                      |
| Bulk Ordering                            | Lead module entry; lead order writes under migrations 008/041                                                               | Routine ordering, preferably spend limits and approval for exceptional orders                                            |
| Documents                                | Employee module; lead document create/update/delete per migration 099                                                       | Read authorized docs; delegate operational publishing without deletion or role escalation                                |
| Reporting                                | Lead module entry, default view_reports true; page gates cash charts by cash module/manager                                 | Operational reports only; separate from revenue, cost, payroll and tips                                                  |
| Tasks                                    | Manager minimum role; manager-only task writes in migration 041                                                             | Lead assignment/monitoring; employee reads/status updates limited to assigned tasks                                      |
| Cash Deposits                            | Manager minimum role; manager insert/update/delete in migration 041                                                         | Lead record-only submission of end-of-day deposit, no historical financial reports, no editing/deleting approved records |
| Items / Recipe Costing                   | Manager minimum role                                                                                                        | Keep financial costing/pricing hidden; consider separate inventory counts or recipe reference view                       |
| Budget / Payroll Export / Owner settings | Manager or owner gates, depending on feature                                                                                | No supervisory access                                                                                                    |

## Security findings / follow-up before expanding privileges

- `tenant_role_settings` (079/094) supplies flags that `AuthContext.hasPermission`
  consumes, but the module registry uses role hierarchy instead. Several flags
  (e.g. manage_tasks, manage_equipment, manage_cash_deposits, manage_orders,
  view_reports) are not used by the corresponding pages. Toggling them will not
  safely delegate those modules. Existing default lead flags include
  approve_time_off, approve_time_edits, manage_shifts and view_reports; the
  time-edit frontend/server manager requirement is stricter than the flag.
- Time-off/shift DB policies use role floors, not the corresponding tenant
  settings. Hiding an approval button is not proof that a direct request fails.
- Migration 041's cash activity SELECT is tenant-scoped, not manager-scoped.
  Earlier/later policy interactions must be checked against the live catalog;
  hiding Cash Deposits alone is not a confidentiality guarantee. Audit direct
  Supabase reads of cash, tip and personnel data before promising confidentiality.
- Lead tip-payout calculation is allowed by the Express handler; approved
  payouts require manager/owner. The existing personal tips endpoint selects
  only the authenticated, linked employee's approved payouts.
- PIN masking in this PR protects against casual shoulder-surfing only, not
  access to a PIN already returned in the authenticated profile payload.

## Proposed implementation (separate approval)

Extend tenant role settings with narrowly scoped capabilities for team schedule
read/edit, team attendance read, team time-off read/approve, assigned task read/
complete and task assignment, maintenance reporting/management, bulk orders,
operational document publishing, and deposit submission. Keep sensitive
capabilities distinct (payroll export, approved tip publication, financial
reporting, pricing, deposit revision/deletion). Apply defaults conservatively,
and do not silently elevate existing roles. Wire the same tenant-scoped
authorization into SQL RLS/RPCs, Express API handlers and client routes,
navigation and action buttons. Add negative tests across adjacent roles and
cross-tenant access, audit privileged mutations, and test the live schema in
staging before any migration is deployed. Obtain owner approval for desired
lead grants first.
