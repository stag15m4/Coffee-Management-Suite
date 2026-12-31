import type { PermissionKey, TenantRoleSetting } from '@/hooks/use-role-settings';
import { MODULE_REGISTRY, type ModuleId, type UserRole } from './module-registry';

export const SUPERVISOR_PERMISSIONS = {
  view_team_attendance: 'calendar-workforce',
  view_team_time_off: 'calendar-workforce',
  edit_team_schedule: 'calendar-workforce',
  submit_cash_deposits: 'cash-deposit',
  manage_tasks: 'admin-tasks',
  manage_orders: 'bulk-ordering',
  manage_tip_payouts: 'tip-payout',
  publish_operational_documents: 'document-library',
} as const satisfies Partial<Record<PermissionKey, ModuleId>>;

export type SupervisorPermission = keyof typeof SUPERVISOR_PERMISSIONS;

export function supervisorHasPermission(
  role: UserRole | undefined,
  settings: TenantRoleSetting[] | null,
  enabled: ModuleId[],
  permission: SupervisorPermission
) {
  return (
    role === 'lead' &&
    enabled.includes(SUPERVISOR_PERMISSIONS[permission]) &&
    settings?.find((s) => s.role === 'lead')?.[permission] === true
  );
}

const rank: Record<UserRole, number> = { employee: 1, lead: 2, manager: 3, owner: 4 };

export function roleCanAccessModule(
  role: UserRole | undefined,
  settings: TenantRoleSetting[] | null,
  enabled: ModuleId[],
  module: ModuleId
): boolean {
  if (!role || !enabled.includes(module)) return false;
  if (rank[role] < rank.manager) {
    if (module === 'reporting') return false;
    if (module === 'tip-payout') return supervisorHasPermission(role, settings, enabled, 'manage_tip_payouts');
    if (module === 'admin-tasks') return true;
    if (module === 'cash-deposit') return supervisorHasPermission(role, settings, enabled, 'submit_cash_deposits');
    if (module === 'bulk-ordering') return supervisorHasPermission(role, settings, enabled, 'manage_orders');
  }
  return !!MODULE_REGISTRY[module] && rank[role] >= rank[MODULE_REGISTRY[module].minRole];
}
