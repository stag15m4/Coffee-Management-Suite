import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MODULE_IDS, MODULE_REGISTRY, type ModuleId, type UserRole } from '../../client/src/lib/module-registry';

import { roleCanAccessModule } from '../../client/src/lib/supervisor-access';
import type { TenantRoleSetting } from '../../client/src/hooks/use-role-settings';

const state = vi.hoisted(() => ({
  role: 'employee' as UserRole,
  exempt: false,
  viewingTenant: false,
  enabled: [] as ModuleId[],
  settings: null as TenantRoleSetting[] | null,
}));
const hierarchy: Record<UserRole, number> = { employee: 1, lead: 2, manager: 3, owner: 4 };
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    profile: { role: state.role, is_exempt: state.exempt, full_name: 'Test staff' },
    user: { id: 'staff' },
    tenant: { id: 'tenant', name: 'Shop' },
    enabledModules: state.enabled,
    canAccessModule: (id: ModuleId) => roleCanAccessModule(state.role, state.settings, state.enabled, id),
    hasPermission: (key: keyof TenantRoleSetting) =>
      state.role === 'lead' && state.settings?.find((r) => r.role === 'lead')?.[key] === true,
    hasRole: (role: UserRole) => hierarchy[state.role] >= hierarchy[role],
    isPlatformAdmin: false,
    adminViewingTenant: state.viewingTenant,
    accessibleLocations: [],
    loading: false,
  }),
}));
vi.mock('@/hooks/use-term', () => ({ useTerm: () => ({ termPlural: (key: string) => key }) }));
vi.mock('@/hooks/use-module-rollout', () => ({
  useModuleRollout: () => ({ getRolloutBadge: () => 'Internal' }),
}));
vi.mock('@/contexts/ThemeProvider', () => ({ useTheme: () => ({ meta: {} }) }));
vi.mock('@/hooks/use-trial-status', () => ({
  useTrialStatus: () => ({ isTrial: false, trialExpired: false, trialDaysLeft: null }),
}));
vi.mock('@/lib/supabase-queries', () => ({ supabase: {} }));
vi.mock('wouter', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
  Redirect: () => null,
  useLocation: () => ['/', vi.fn()],
  useSearch: () => '',
}));
vi.mock('@/hooks/use-module-tracking', () => ({ useModuleTracking: () => {} }));

import {
  NavigationProvider,
  useNavigation,
  type NavigationContextType,
} from '../../client/src/components/navigation/NavigationProvider';
import { DesktopSidebar } from '../../client/src/components/navigation/DesktopSidebar';
import { BottomTabBar } from '../../client/src/components/navigation/BottomTabBar';
import { ProtectedRoute } from '../../client/src/components/ProtectedRoute';
import { KioskPin } from '../../client/src/components/staff/KioskPin';
import { ModuleBar } from '../../client/src/components/dashboard/ModuleBar';

function renderNavigation(
  role: UserRole,
  enabled: ModuleId[] = [...MODULE_IDS],
  exempt = false,
  settings: TenantRoleSetting[] | null = null
) {
  Object.assign(state, { role, enabled, exempt, settings, viewingTenant: false });
  let nav!: NavigationContextType;
  function Capture() {
    nav = useNavigation();
    return (
      <>
        <DesktopSidebar />
        <BottomTabBar />
        <ModuleBar enabledModules={enabled} />
      </>
    );
  }
  const markup = renderToStaticMarkup(
    <NavigationProvider>
      <Capture />
    </NavigationProvider>
  );
  return { nav, markup };
}

describe('permission-aware navigation', () => {
  it.each(['employee', 'lead', 'manager', 'owner'] as const)(
    'exposes only modules allowed for %s in every nav collection',
    (role) => {
      const { nav, markup } = renderNavigation(role);
      const allowed = MODULE_IDS.filter((id) => roleCanAccessModule(role, null, [...MODULE_IDS], id));
      expect(nav.primaryItems.map((item) => item.id)).toEqual(['dashboard', ...allowed]);
      expect(nav.primaryItems.every((item) => item.isAccessible)).toBe(true);
      expect(nav.mobileTabItems.every((item) => item.isAccessible)).toBe(true);
      expect(nav.mobileTabItems.filter((item) => item.module).every((item) => allowed.includes(item.module!))).toBe(
        true
      );
      expect(nav.settingsItems.every((item) => item.isAccessible)).toBe(true);
      expect(nav.settingsItems.some((item) => item.id === 'settings-billing')).toBe(role === 'owner');
      for (const id of MODULE_IDS.filter((id) => !allowed.includes(id))) {
        expect(markup).not.toContain('href="' + MODULE_REGISTRY[id].route);
      }
      if (hierarchy[role] < hierarchy.manager) {
        expect(markup).not.toContain('Internal');
        expect(nav.settingsItems).toEqual([]);
      }
    }
  );
  it('omits unsubscribed modules and keeps mobile utility navigation accessible with no modules', () => {
    const { nav, markup } = renderNavigation('owner', []);
    expect(nav.primaryItems.map((item) => item.id)).toEqual(['dashboard']);
    expect(markup).toContain('More');
    expect(markup).not.toContain('href="/cash-deposit"');
  });
  it('omits stale export and exempt time clock tabs without hiding schedule and time off', () => {
    const { nav } = renderNavigation('lead', ['calendar-workforce'], true);
    expect(nav.primaryItems.find((item) => item.module === 'calendar-workforce')?.tabs?.map((tab) => tab.id)).toEqual([
      'schedule',
      'time-off',
      'compliance',
    ]);
  });
  it('still denies direct navigation to manager-only modules for leads', () => {
    renderNavigation('lead');
    const html = renderToStaticMarkup(
      <ProtectedRoute module="cash-deposit">
        <div>Restricted data</div>
      </ProtectedRoute>
    );
    expect(html).toContain('Access Denied');
    expect(html).not.toContain('Restricted data');
  });
  it('shows delegated cash deposit and purchasing only when enabled for a lead', () => {
    const settings = [{ role: 'lead', submit_cash_deposits: true, manage_orders: true }] as TenantRoleSetting[];
    const { nav } = renderNavigation('lead', ['cash-deposit', 'bulk-ordering', 'tip-payout'], false, settings);
    expect(nav.primaryItems.map((item) => item.id)).toEqual(['dashboard', 'cash-deposit', 'bulk-ordering']);
    expect(
      renderNavigation('employee', ['cash-deposit', 'bulk-ordering'], false, settings).nav.primaryItems.map(
        (item) => item.id
      )
    ).toEqual(['dashboard']);
    expect(renderNavigation('lead', [], false, settings).nav.primaryItems.map((item) => item.id)).toEqual([
      'dashboard',
    ]);
  });
  it('shows full Tip Payouts only to explicitly delegated leads', () => {
    const enabled: ModuleId[] = ['tip-payout'];
    expect(renderNavigation('lead', enabled).nav.primaryItems.map((item) => item.id)).toEqual(['dashboard']);
    const settings = [{ role: 'lead', manage_tip_payouts: true }] as TenantRoleSetting[];
    const { nav } = renderNavigation('lead', enabled, false, settings);
    expect(nav.primaryItems.map((item) => item.id)).toEqual(['dashboard', 'tip-payout']);
    expect(renderNavigation('employee', enabled, false, settings).nav.primaryItems.map((item) => item.id)).toEqual([
      'dashboard',
    ]);
  });
  it('masks the actual PIN in rendered markup until intentionally revealed', () => {
    const html = renderToStaticMarkup(<KioskPin pin="7539" />);
    expect(html).not.toContain('7539');
    expect(html).toContain('Show kiosk PIN');
  });
});
