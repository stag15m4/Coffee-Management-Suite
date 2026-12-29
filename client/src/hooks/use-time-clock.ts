import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase-queries';
import { payPeriodBounds } from '@/lib/timesheet-snapshot';
import { useAuth } from '@/contexts/AuthContext';

export interface TimeClockBreak {
  id: string;
  tenant_id: string;
  time_clock_entry_id: string;
  break_start: string;
  break_end: string | null;
  break_type: string;
  created_at: string;
  external_id?: string | null;
}

export interface TimeClockEntry {
  id: string;
  tenant_id: string;
  employee_id: string;
  clock_in: string;
  clock_out: string | null;
  notes: string | null;
  is_edited: boolean;
  edited_by: string | null;
  edited_at: string | null;
  created_at: string;
  updated_at: string;
  employee_name?: string;
  employee_avatar?: string | null;
  breaks?: TimeClockBreak[];
  source?: string;
  external_id?: string | null;
}

function mapEntry(e: any): TimeClockEntry {
  return {
    ...e,
    employee_name: e.employee?.full_name ?? null,
    employee_avatar: e.employee?.avatar_url ?? null,
    breaks: e.time_clock_breaks ?? [],
  };
}

const ENTRY_SELECT = '*, employee:user_profiles!employee_id(full_name, avatar_url), time_clock_breaks(*)';

/** All currently-clocked-in entries for a given tenant (manager view). */
export function useActiveClockedIn(tenantId?: string) {
  return useQuery({
    queryKey: ['time-clock-active-all', tenantId],
    queryFn: async () => {
      if (!tenantId) return [];
      const { data, error } = await supabase
        .from('time_clock_entries')
        .select(ENTRY_SELECT)
        .eq('tenant_id', tenantId)
        .is('clock_out', null)
        .order('clock_in', { ascending: false });
      if (error) throw error;
      return (data || []).map(mapEntry);
    },
    enabled: !!tenantId,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useActiveClockEntry(enabled = true) {
  const { tenant, user } = useAuth();
  return useQuery({
    queryKey: ['time-clock-active', tenant?.id, user?.id],
    queryFn: async () => {
      if (!tenant?.id || !user?.id) return null;
      const { data, error } = await supabase
        .from('time_clock_entries')
        .select(ENTRY_SELECT)
        .eq('tenant_id', tenant.id)
        .eq('employee_id', user.id)
        .is('clock_out', null)
        .order('clock_in', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data ? mapEntry(data) : null;
    },
    enabled: enabled && !!tenant?.id && !!user?.id,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}

export function useClockIn() {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (notes?: string) => {
      if (!tenant?.id || !user?.id) throw new Error('No tenant or user');
      const { data, error } = await supabase
        .from('time_clock_entries')
        .insert({
          tenant_id: tenant.id,
          employee_id: user.id,
          clock_in: new Date().toISOString(),
          notes: notes ?? null,
        })
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approval'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approvals'] });
      queryClient.invalidateQueries({ queryKey: ['time-clock-active'] });
    },
  });
}

export function useClockOut() {
  const { tenant } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes?: string }) => {
      if (!tenant?.id) throw new Error('No tenant selected');
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Please sign in again');

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      let response: Response;
      try {
        response = await fetch('/api/time-clock/clock-out', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ tenantId: tenant.id, entryId: id, notes }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error || 'Failed to clock out');
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approval'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approvals'] });
      queryClient.invalidateQueries({ queryKey: ['time-clock-active'] });
    },
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock-active'] });
    },
  });
}

export function useStartBreak() {
  const { tenant } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ entryId, breakType }: { entryId: string; breakType?: string }) => {
      if (!tenant?.id) throw new Error('No tenant');
      const { data, error } = await supabase
        .from('time_clock_breaks')
        .insert({
          tenant_id: tenant.id,
          time_clock_entry_id: entryId,
          break_start: new Date().toISOString(),
          break_type: breakType ?? 'break',
        })
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock-active'] });
      queryClient.invalidateQueries({ queryKey: ['time-clock'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approval'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approvals'] });
    },
  });
}

export function useEndBreak() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (breakId: string) => {
      const { data, error } = await supabase
        .from('time_clock_breaks')
        .update({ break_end: new Date().toISOString() })
        .eq('id', breakId)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock-active'] });
      queryClient.invalidateQueries({ queryKey: ['time-clock'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approval'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approvals'] });
    },
  });
}

export function useTimeClockEntries(startDate: string, endDate: string, employeeId?: string, enabled = true) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ['time-clock', tenant?.id, startDate, endDate, employeeId ?? 'all'],
    queryFn: async () => {
      if (!tenant?.id) return [];
      let query = supabase
        .from('time_clock_entries')
        .select(ENTRY_SELECT)
        .eq('tenant_id', tenant.id)
        .gte('clock_in', `${startDate}T00:00:00`)
        .lte('clock_in', `${endDate}T23:59:59`)
        .order('clock_in', { ascending: false });
      if (employeeId) {
        query = query.eq('employee_id', employeeId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map(mapEntry);
    },
    enabled: enabled && !!tenant?.id && !!startDate && !!endDate,
    staleTime: 30_000,
  });
}

/** Fetch all time clock entries for a pay period (all employees). Used by Timesheets grid. */
export function usePayPeriodTimeClockEntries(periodStart: string, periodEnd: string) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ['time-clock', tenant?.id, periodStart, periodEnd, 'all'],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from('time_clock_entries')
        .select(ENTRY_SELECT)
        .eq('tenant_id', tenant.id)
        .lt('clock_in', payPeriodBounds(periodStart, periodEnd).end)
        .or(`clock_out.gt.${payPeriodBounds(periodStart, periodEnd).start},clock_out.is.null`)
        .order('clock_in', { ascending: false });
      if (error) throw error;
      return (data || []).map(mapEntry);
    },
    enabled: !!tenant?.id && !!periodStart && !!periodEnd,
    staleTime: 30_000,
  });
}

/** Fetch time clock entries for a single employee in a pay period. Used by drill-down. */
export function useEmployeePayPeriodEntries(employeeId: string, periodStart: string, periodEnd: string) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ['time-clock', tenant?.id, periodStart, periodEnd, employeeId],
    queryFn: async () => {
      if (!tenant?.id || !employeeId) return [];
      const { data, error } = await supabase
        .from('time_clock_entries')
        .select(ENTRY_SELECT)
        .eq('tenant_id', tenant.id)
        .eq('employee_id', employeeId)
        .lt('clock_in', payPeriodBounds(periodStart, periodEnd).end)
        .or(`clock_out.gt.${payPeriodBounds(periodStart, periodEnd).start},clock_out.is.null`)
        .order('clock_in', { ascending: true });
      if (error) throw error;
      return (data || []).map(mapEntry);
    },
    enabled: !!tenant?.id && !!employeeId && !!periodStart && !!periodEnd,
    staleTime: 30_000,
  });
}

/** Update manager_notes on a time clock entry. */
export function useUpdateEntryManagerNotes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, manager_notes }: { id: string; manager_notes: string }) => {
      const { data, error } = await supabase
        .from('time_clock_entries')
        .update({ manager_notes, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approval'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approvals'] });
    },
  });
}

export function useEditTimeClockEntry() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      clock_in,
      clock_out,
      notes,
    }: {
      id: string;
      clock_in?: string;
      clock_out?: string;
      notes?: string;
    }) => {
      if (!user?.id) throw new Error('No user');
      const updates: any = {
        is_edited: true,
        edited_by: user.id,
        edited_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (clock_in !== undefined) updates.clock_in = clock_in;
      if (clock_out !== undefined) updates.clock_out = clock_out;
      if (notes !== undefined) updates.notes = notes;
      const { data, error } = await supabase.from('time_clock_entries').update(updates).eq('id', id).select().single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['time-clock'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approval'] });
      queryClient.invalidateQueries({ queryKey: ['timesheet-approvals'] });
      queryClient.invalidateQueries({ queryKey: ['time-clock-active'] });
    },
  });
}
