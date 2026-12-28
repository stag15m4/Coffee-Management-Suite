import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase-queries';
import { useAuth } from '@/contexts/AuthContext';

// ─── Types ────────────────────────────────────────────────

export type PolicyType = 'none' | 'accrual' | 'fixed_annual' | 'milestone';
export type GrantMethod = 'upfront' | 'per_pay_period';
export type CarryoverType = 'none' | 'unlimited' | 'capped';
export type TimeOffCategory = 'vacation' | 'sick' | 'personal' | 'bereavement' | 'other';

export interface MilestoneTier {
  after_months: number;
  accrual_hours: number;
  accrual_per_hours_worked: number;
}

export interface TimeOffPolicy {
  id: string;
  tenant_id: string;
  name: string;
  policy_type: PolicyType;
  categories: TimeOffCategory[];
  accrual_hours: number;
  accrual_per_hours_worked: number;
  annual_hours: number;
  grant_method: GrantMethod;
  milestone_tiers: MilestoneTier[];
  max_balance_hours: number | null;
  carryover_type: CarryoverType;
  carryover_max_hours: number;
  waiting_period_days: number;
  eligible_roles: string[];
  eligible_employee_ids: string[];
  accrual_source: 'cms' | 'connecteam';
  effective_date: string;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type InsertTimeOffPolicy = {
  name: string;
  policy_type: PolicyType;
  categories?: TimeOffCategory[];
  accrual_hours?: number;
  accrual_per_hours_worked?: number;
  annual_hours?: number;
  grant_method?: GrantMethod;
  milestone_tiers?: MilestoneTier[];
  max_balance_hours?: number | null;
  carryover_type?: CarryoverType;
  carryover_max_hours?: number;
  waiting_period_days?: number;
  eligible_roles?: string[];
  eligible_employee_ids?: string[];
  accrual_source?: 'cms' | 'connecteam';
  effective_date?: string;
};

export type UpdateTimeOffPolicy = Partial<InsertTimeOffPolicy> & { is_active?: boolean };

export interface TimeOffBalance {
  id: string;
  tenant_id: string;
  employee_id: string;
  policy_id: string;
  balance_hours: number;
  used_hours: number;
  pending_hours: number;
  year: number;
  created_at: string;
  updated_at: string;
  // Joined fields
  policy_name?: string;
  policy_type?: PolicyType;
  policy_categories?: TimeOffCategory[];
  employee_name?: string;
}

export type AccrualEntryType =
  | 'accrual'
  | 'usage'
  | 'adjustment'
  | 'carryover'
  | 'grant'
  | 'pending'
  | 'pending_release';

export interface AccrualLogEntry {
  id: string;
  tenant_id: string;
  employee_id: string;
  policy_id: string;
  balance_id: string;
  entry_type: AccrualEntryType;
  hours: number;
  description: string | null;
  reference_id: string | null;
  created_by: string | null;
  created_at: string;
}

// ─── Policy Hooks ─────────────────────────────────────────

export function useTimeOffPolicies() {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ['time-off-policies', tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from('time_off_policies')
        .select('*')
        .eq('tenant_id', tenant.id)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return (data || []) as TimeOffPolicy[];
    },
    enabled: !!tenant?.id,
    staleTime: 60_000,
  });
}

export function useCreateTimeOffPolicy() {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (policy: InsertTimeOffPolicy) => {
      if (!tenant?.id || !user?.id) throw new Error('No tenant or user');
      const { data, error } = await supabase
        .from('time_off_policies')
        .insert({
          ...policy,
          tenant_id: tenant.id,
          created_by: user.id,
        })
        .select()
        .single();
      if (error) throw error;
      return data as TimeOffPolicy;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-off-policies'] });
    },
  });
}

export function useUpdateTimeOffPolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, updates }: { id: string; updates: UpdateTimeOffPolicy }) => {
      const { data, error } = await supabase
        .from('time_off_policies')
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      return data as TimeOffPolicy;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-off-policies'] });
    },
  });
}

export function useDeleteTimeOffPolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('time_off_policies').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-off-policies'] });
      queryClient.invalidateQueries({ queryKey: ['time-off-balances'] });
    },
  });
}

// ─── Balance Hooks ────────────────────────────────────────

const BALANCE_SELECT = `*, policy:time_off_policies!policy_id(name, policy_type, categories)`;

function mapBalance(b: any): TimeOffBalance {
  return {
    ...b,
    balance_hours: Number(b.balance_hours),
    used_hours: Number(b.used_hours),
    pending_hours: Number(b.pending_hours),
    policy_name: b.policy?.name ?? null,
    policy_type: b.policy?.policy_type ?? null,
    policy_categories: b.policy?.categories ?? [],
  };
}

/** All balances for the current year across all employees in the tenant. */
export function useTimeOffBalances(year?: number) {
  const { tenant } = useAuth();
  const currentYear = year ?? new Date().getFullYear();
  return useQuery({
    queryKey: ['time-off-balances', tenant?.id, currentYear],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from('time_off_balances')
        .select(BALANCE_SELECT)
        .eq('tenant_id', tenant.id)
        .eq('year', currentYear);
      if (error) throw error;
      return (data || []).map(mapBalance);
    },
    enabled: !!tenant?.id,
    staleTime: 30_000,
  });
}

/** Current user's own balances for the current year. */
export function useMyTimeOffBalances(year?: number) {
  const { tenant, user } = useAuth();
  const currentYear = year ?? new Date().getFullYear();
  return useQuery({
    queryKey: ['time-off-balances-mine', tenant?.id, user?.id, currentYear],
    queryFn: async () => {
      if (!tenant?.id || !user?.id) return [];
      const { data, error } = await supabase
        .from('time_off_balances')
        .select(BALANCE_SELECT)
        .eq('tenant_id', tenant.id)
        .eq('employee_id', user.id)
        .eq('year', currentYear);
      if (error) throw error;
      return (data || []).map(mapBalance);
    },
    enabled: !!tenant?.id && !!user?.id,
    staleTime: 30_000,
  });
}

/** Balances for a specific employee. */
export function useEmployeeTimeOffBalances(employeeId: string, year?: number) {
  const { tenant } = useAuth();
  const currentYear = year ?? new Date().getFullYear();
  return useQuery({
    queryKey: ['time-off-balances', tenant?.id, employeeId, currentYear],
    queryFn: async () => {
      if (!tenant?.id || !employeeId) return [];
      const { data, error } = await supabase
        .from('time_off_balances')
        .select(BALANCE_SELECT)
        .eq('tenant_id', tenant.id)
        .eq('employee_id', employeeId)
        .eq('year', currentYear);
      if (error) throw error;
      return (data || []).map(mapBalance);
    },
    enabled: !!tenant?.id && !!employeeId,
    staleTime: 30_000,
  });
}

// ─── Accrual Log Hooks ────────────────────────────────────

export function useAccrualLog(employeeId?: string) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ['accrual-log', tenant?.id, employeeId ?? 'all'],
    queryFn: async () => {
      if (!tenant?.id) return [];
      let query = supabase
        .from('time_off_accrual_log')
        .select('*')
        .eq('tenant_id', tenant.id)
        .order('created_at', { ascending: false })
        .limit(100);
      if (employeeId) {
        query = query.eq('employee_id', employeeId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as AccrualLogEntry[];
    },
    enabled: !!tenant?.id,
    staleTime: 30_000,
  });
}
