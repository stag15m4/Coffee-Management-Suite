import { getErrorMessage } from '@/lib/utils';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase-queries';
import { useAppResume } from '@/hooks/use-app-resume';
import { useLocationChange } from '@/hooks/use-location-change';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { useToast } from '@/hooks/use-toast';
import { CoffeeLoader } from '@/components/CoffeeLoader';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Users } from 'lucide-react';

import {
  CC_FEE_RATE,
  TipEmployee,
  ImportedHours,
  UnmatchedEntry,
  isEmployeeActiveForWeek,
  isEmployeeTipEligible,
} from '@/components/tip-payout/types';
import {
  formatHoursMinutes,
  getMonday,
  getWeekRange,
  calcNetHoursFromEntry,
  parseTipHours,
  TimeclockEntry,
} from '@/components/tip-payout/utils';
import {
  buildCsvContent,
  buildWeeklyPdfHtml,
  buildHistoricalGroupHtml,
  buildHistoricalIndividualHtml,
  buildLoadingHtml,
} from '@/components/tip-payout/export-helpers';
import { TipPayoutHeader } from '@/components/tip-payout/TipPayoutHeader';
import { DailyTipsEntry } from '@/components/tip-payout/DailyTipsEntry';
import { EmployeeHoursEntry } from '@/components/tip-payout/EmployeeHoursEntry';
import { TeamHoursVerify } from '@/components/tip-payout/TeamHoursVerify';
import { PayoutSummary } from '@/components/tip-payout/PayoutSummary';
import { HistoricalExport } from '@/components/tip-payout/HistoricalExport';
import { SpecialEvents } from '@/components/tip-payout/SpecialEvents';
import { TimeclockImportDialog } from '@/components/tip-payout/TimeclockImportDialog';
import { MoveWeekDialog } from '@/components/tip-payout/MoveWeekDialog';
import { colors } from '@/lib/colors';
import { ModuleIntroNudge } from '@/components/onboarding/ModuleIntroNudge';

export default function TipPayout() {
  const { tenant, branding, primaryTenant, hasRole } = useAuth();
  const canDelete = hasRole('manager');
  const { toast } = useToast();

  // Location-aware branding
  const isChildLocation = !!tenant?.parent_tenant_id;
  const displayName = isChildLocation ? tenant?.name : branding?.company_name || tenant?.name || 'Erwin Mills Coffee';
  const orgName = primaryTenant?.name || branding?.company_name || '';
  const companyName = branding?.company_name || displayName || 'Coffee Co.';

  // Core data state
  const [weekKey, setWeekKeyRaw] = useState(() => {
    return (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('tip-payout-weekKey')) || getMonday();
  });
  const setWeekKey = useCallback((key: string) => {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('tip-payout-weekKey', key);
    setWeekKeyRaw(key);
  }, []);
  const [employeeHours, setEmployeeHours] = useState<Record<string, number>>({});
  const [employeePtoHours, setEmployeePtoHours] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [approvalStatus, setApprovalStatus] = useState<'approved' | 'pending' | 'rejected' | null>(null);
  const [approving, setApproving] = useState(false);

  // Tips entry
  const [cashEntries, setCashEntries] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [ccEntries, setCcEntries] = useState<number[]>([0, 0, 0, 0, 0, 0, 0]);
  const [savingTips, setSavingTips] = useState(false);

  // Hours entry - persisted to sessionStorage to survive React Query refetches
  const hoursFormKey = `tip-payout-hours-${tenant?.id || 'default'}-${weekKey}`;
  const [selectedEmployee, setSelectedEmployee, _clearSelectedEmployee] = usePersistedState(`${hoursFormKey}-emp`, '');
  const [hoursInput, setHoursInput, _clearHoursInput] = usePersistedState(`${hoursFormKey}-hrs`, '');
  const [minutesInput, setMinutesInput, _clearMinutesInput] = usePersistedState(`${hoursFormKey}-min`, '');
  const [ptoHoursInput, setPtoHoursInput] = usePersistedState(`${hoursFormKey}-pto`, '');
  const [savingHours, setSavingHours] = useState(false);

  // Never carry an unsaved employee/PTO entry into another location or week.
  useEffect(() => {
    setSelectedEmployee('');
    setHoursInput('');
    setMinutesInput('');
    setPtoHoursInput('');
  }, [tenant?.id, weekKey, setSelectedEmployee, setHoursInput, setMinutesInput, setPtoHoursInput]);

  // Hours verification
  const [teamHoursCheck, setTeamHoursCheck] = useState('');
  const [teamMinutesCheck, setTeamMinutesCheck] = useState('');
  const [hoursVerifyResult, setHoursVerifyResult] = useState<{ match: boolean; message: string } | null>(null);

  // Employee management
  const [allEmployees, setAllEmployees] = useState<TipEmployee[]>([]);
  // Active for the currently-viewed week — includes someone terminated
  // mid-week whose termination date still covers this week, so their
  // partial-week hours remain enterable/correctable even after they've
  // been deactivated for future weeks.
  const employees = useMemo(
    () => allEmployees.filter((e) => isEmployeeActiveForWeek(e, weekKey)),
    [allEmployees, weekKey]
  );
  const [showInactive, setShowInactive] = useState(false);
  const [newEmployeeName, setNewEmployeeName] = useState('');
  const [newEmployeeEmail, setNewEmployeeEmail] = useState('');
  const [addingEmployee, setAddingEmployee] = useState(false);
  const [sendingStatements, setSendingStatements] = useState(false);
  const [manageDialogOpen, setManageDialogOpen] = useState(false);

  // Move week dialog
  const [moveWeekDialogOpen, setMoveWeekDialogOpen] = useState(false);

  // Timeclock import
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importPreviewData, setImportPreviewData] = useState<ImportedHours[]>([]);
  const [importUnmatched, setImportUnmatched] = useState<UnmatchedEntry[]>([]);
  const [importSkippedCount, setImportSkippedCount] = useState(0);
  const [importLoading, setImportLoading] = useState(false);
  const [importConfirming, setImportConfirming] = useState(false);

  // Historical export
  const [historyStartDate, setHistoryStartDate] = useState('');
  const [historyEndDate, setHistoryEndDate] = useState('');
  const [historyExportType, setHistoryExportType] = useState<'group' | 'individual'>('group');
  const [historySelectedEmployee, setHistorySelectedEmployee] = useState('');
  const [exportingHistory, setExportingHistory] = useState(false);

  // Server-side validation

  // --- Data loading ---

  const loadEmployees = useCallback(async () => {
    if (!tenant?.id) return;
    try {
      // One request supplies both the active payout list and the management list.
      // Previously this page queried tip_employees twice on every load/resume/location change.
      const { data, error } = await supabase.from('tip_employees').select('*').eq('tenant_id', tenant.id).order('name');
      if (error) throw error;
      const all = data || [];
      // isEmployeeActiveForWeek treats is_active === null as active (older
      // rows predate the column being consistently set — server code
      // elsewhere, e.g. squareService's employee matching, already does the
      // same) and also keeps someone whose termination date still covers
      // the viewed week. `employees` (the week-scoped derived list used by
      // the hours dropdown and timeclock-import matching) is computed from
      // `allEmployees` below, not set directly here.
      setAllEmployees(all);
    } catch (error: unknown) {
      console.error('Error loading employees:', error);
      toast({ title: 'Error loading employees', description: getErrorMessage(error), variant: 'destructive' });
    }
  }, [tenant?.id, toast]);

  const loadWeekData = useCallback(
    async (silent = false) => {
      if (!tenant?.id) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      try {
        const { data: weekData, error: weekError } = await supabase
          .from('tip_weekly_data')
          .select('*')
          .eq('tenant_id', tenant.id)
          .eq('week_key', weekKey)
          .maybeSingle();
        if (weekError) throw weekError;

        if (weekData) {
          setCashEntries(weekData.cash_entries || [0, 0, 0, 0, 0, 0, 0]);
          setCcEntries(weekData.cc_entries || [0, 0, 0, 0, 0, 0, 0]);
        } else {
          setCashEntries([0, 0, 0, 0, 0, 0, 0]);
          setCcEntries([0, 0, 0, 0, 0, 0, 0]);
        }

        const { data: hoursData, error: hoursError } = await supabase
          .from('tip_employee_hours')
          .select('*, tip_employees(name)')
          .eq('tenant_id', tenant.id)
          .eq('week_key', weekKey);
        if (hoursError) throw hoursError;

        const hoursMap: Record<string, number> = {};
        const ptoMap: Record<string, number> = {};
        (hoursData || []).forEach((h: any) => {
          if (h.tip_employees?.name) {
            hoursMap[h.tip_employees.name] = parseFloat(h.hours) || 0;
            ptoMap[h.tip_employees.name] = Number(h.pto_hours) || 0;
          }
        });
        setEmployeeHours(hoursMap);
        setEmployeePtoHours(ptoMap);
        const { data: approval, error: approvalError } = await supabase
          .from('tip_payout_approvals')
          .select('status')
          .eq('tenant_id', tenant.id)
          .eq('week_key', weekKey)
          .maybeSingle();
        if (approvalError) throw approvalError;
        setApprovalStatus(approval?.status ?? null);
      } catch (error: unknown) {
        console.error('Error loading week data:', error);
        toast({ title: 'Error loading data', description: getErrorMessage(error), variant: 'destructive' });
      } finally {
        setLoading(false);
      }
    },
    [tenant?.id, weekKey, toast]
  );

  useEffect(() => {
    if (tenant?.id) {
      loadEmployees();
    }
  }, [tenant?.id, loadEmployees]);

  useEffect(() => {
    loadWeekData();
  }, [loadWeekData]);

  useAppResume(() => {
    if (tenant?.id) {
      loadEmployees();
      loadWeekData(true);
    }
  }, [tenant?.id, loadEmployees, loadWeekData]);

  useLocationChange(() => {
    loadEmployees();
    loadWeekData();
  }, [loadEmployees, loadWeekData]);

  // --- Mutations ---

  const addEmployee = async () => {
    if (!tenant?.id || !newEmployeeName.trim()) {
      toast({ title: 'Please enter an employee name', variant: 'destructive' });
      return;
    }
    setAddingEmployee(true);
    try {
      const { error } = await supabase.from('tip_employees').insert({
        tenant_id: tenant.id,
        name: newEmployeeName.trim(),
        email: newEmployeeEmail.trim() || null,
      });
      if (error) {
        if (error.code === '23505') {
          toast({ title: 'Employee already exists', variant: 'destructive' });
        } else {
          throw error;
        }
      } else {
        toast({ title: `${newEmployeeName.trim()} added!` });
        setNewEmployeeName('');
        setNewEmployeeEmail('');
        loadEmployees();
      }
    } catch (error: unknown) {
      toast({ title: 'Error adding employee', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setAddingEmployee(false);
    }
  };

  const updateEmployeeEmail = async (employeeId: string, email: string) => {
    if (!tenant?.id) return;
    try {
      const { error } = await supabase
        .from('tip_employees')
        .update({ email: email || null })
        .eq('id', employeeId)
        .eq('tenant_id', tenant.id);
      if (error) throw error;
      toast({ title: 'Email updated' });
      loadEmployees();
    } catch (error: unknown) {
      toast({ title: 'Error updating email', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  const updateEmployeeTerminationDate = async (employeeId: string, terminationDate: string) => {
    if (!tenant?.id) return;
    try {
      // Setting a date also deactivates them in the same update — a
      // termination date with is_active still true isn't a state worth
      // supporting, and the whole point is one action instead of two.
      // Clearing the date does NOT auto-reactivate; that stays an explicit
      // separate action via Reactivate, since they may be inactive for an
      // unrelated reason.
      const payload: { termination_date: string | null; is_active?: boolean } = {
        termination_date: terminationDate || null,
      };
      if (terminationDate) payload.is_active = false;
      const { error } = await supabase
        .from('tip_employees')
        .update(payload)
        .eq('id', employeeId)
        .eq('tenant_id', tenant.id);
      if (error) throw error;
      toast({ title: terminationDate ? 'Termination date set' : 'Termination date cleared' });
      loadEmployees();
    } catch (error: unknown) {
      toast({ title: 'Error updating termination date', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  const toggleEmployeeActive = async (employeeId: string, newActiveStatus: boolean) => {
    if (!tenant?.id) return;
    try {
      // Reactivating also clears any termination date — a stale past date
      // left behind would otherwise keep capping them out of future weeks
      // (termination_date is authoritative once set, see
      // isEmployeeActiveForWeek), silently undoing "Reactivate".
      const payload: { is_active: boolean; termination_date?: null } = { is_active: newActiveStatus };
      if (newActiveStatus) payload.termination_date = null;
      const { error } = await supabase
        .from('tip_employees')
        .update(payload)
        .eq('id', employeeId)
        .eq('tenant_id', tenant.id);
      if (error) throw error;
      toast({
        title: newActiveStatus ? 'Employee reactivated' : 'Employee deactivated',
        description: newActiveStatus
          ? 'Employee can now receive tip hours.'
          : 'Employee will no longer appear in weekly hours entry. Historical data is preserved.',
      });
      loadEmployees();
    } catch (error: unknown) {
      toast({ title: 'Error updating employee', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  const toggleTipEligible = async (employeeId: string, newEligibleStatus: boolean) => {
    if (!tenant?.id) return;
    try {
      const { error } = await supabase
        .from('tip_employees')
        .update({ tip_eligible: newEligibleStatus })
        .eq('id', employeeId)
        .eq('tenant_id', tenant.id);
      if (error) throw error;
      toast({
        title: newEligibleStatus ? 'Employee is now tip-eligible' : 'Employee removed from tip pool',
      });
      loadEmployees();
    } catch (error: unknown) {
      toast({ title: 'Error updating eligibility', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  const saveTips = async () => {
    if (!tenant?.id) return;
    const cashTotal = cashEntries.reduce((a, b) => a + (parseFloat(String(b)) || 0), 0);
    const ccTotal = ccEntries.reduce((a, b) => a + (parseFloat(String(b)) || 0), 0);
    if (cashTotal === 0 && ccTotal === 0) {
      toast({ title: 'Please enter tip amounts', variant: 'destructive' });
      return;
    }
    setSavingTips(true);
    try {
      const { error } = await supabase.from('tip_weekly_data').upsert(
        {
          tenant_id: tenant.id,
          week_key: weekKey,
          cash_tips: cashTotal,
          cc_tips: ccTotal,
          cash_entries: cashEntries,
          cc_entries: ccEntries,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id,week_key' }
      );
      if (error) throw error;
      toast({ title: 'Tips saved!' });
      setApprovalStatus(null);
      loadWeekData();
    } catch (error: unknown) {
      toast({ title: 'Error saving tips', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSavingTips(false);
    }
  };

  const addHours = async () => {
    if (!tenant?.id || !selectedEmployee) {
      toast({ title: 'Please select an employee', variant: 'destructive' });
      return;
    }
    const enteredHours = parseTipHours(hoursInput, minutesInput, ptoHoursInput);
    if (enteredHours === null) {
      toast({
        title: 'Please enter a valid number of hours',
        description:
          'Enter worked hours separately from PTO. Values must be zero or more, minutes under 60, and the combined week no more than 168 hours.',
        variant: 'destructive',
      });
      return;
    }
    const totalHours = enteredHours.hours;
    const employee = employees.find((e) => e.name === selectedEmployee);
    if (!employee) return;

    setSavingHours(true);
    try {
      const { data: existing, error: lookupError } = await supabase
        .from('tip_employee_hours')
        .select('id')
        .eq('tenant_id', tenant.id)
        .eq('employee_id', employee.id)
        .eq('week_key', weekKey)
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (existing) {
        const { error } = await supabase
          .from('tip_employee_hours')
          .update({ ...enteredHours, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
          .eq('tenant_id', tenant.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('tip_employee_hours')
          .insert({ tenant_id: tenant.id, employee_id: employee.id, week_key: weekKey, ...enteredHours });
        if (error) throw error;
      }
      toast({ title: `${selectedEmployee}: ${formatHoursMinutes(totalHours)} saved` });
      setHoursInput('');
      setMinutesInput('');
      setPtoHoursInput('');
      setApprovalStatus(null);
      loadWeekData();
    } catch (error: unknown) {
      toast({ title: 'Error saving hours', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSavingHours(false);
    }
  };

  const deleteHours = async (employeeName: string) => {
    if (!canDelete) return;
    if (!tenant?.id) return;
    const employee = employees.find((e) => e.name === employeeName);
    if (!employee) return;
    try {
      const { error } = await supabase
        .from('tip_employee_hours')
        .delete()
        .eq('tenant_id', tenant.id)
        .eq('employee_id', employee.id)
        .eq('week_key', weekKey);
      if (error) throw error;
      toast({ title: `${employeeName}'s hours removed` });
      setApprovalStatus(null);
      loadWeekData();
    } catch (error: unknown) {
      toast({ title: 'Error deleting hours', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  const editEmployee = (name: string, hours: number) => {
    setSelectedEmployee(name);
    const totalMinutes = Math.round(hours * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    setHoursInput(h.toString());
    setMinutesInput(m.toString());
    setPtoHoursInput(String(employeePtoHours[name] || 0));
  };

  const verifyTeamHours = () => {
    const h = parseInt(teamHoursCheck) || 0;
    const m = Math.min(parseInt(teamMinutesCheck) || 0, 59);
    const declared = h + m / 60;
    const actual = Object.values(employeeHours).reduce((a, b) => a + b, 0);
    const diff = Math.abs(actual - declared);
    if (diff < 0.1) {
      setHoursVerifyResult({ match: true, message: `Perfect! ${formatHoursMinutes(declared)}` });
    } else {
      setHoursVerifyResult({
        match: false,
        message: `Warning: Entered ${formatHoursMinutes(actual)} vs declared ${formatHoursMinutes(declared)} (diff ${diff.toFixed(2)}h)`,
      });
    }
  };

  // --- Timeclock import ---

  const handleImportClick = async () => {
    if (!tenant?.id) return;
    setImportDialogOpen(true);
    setImportLoading(true);
    setImportPreviewData([]);
    setImportUnmatched([]);
    setImportSkippedCount(0);

    try {
      // Build week range: Monday 00:00 to next Monday 00:00, local to the shop.
      // clock_in is TIMESTAMPTZ, and a bare 'YYYY-MM-DDTHH:mm:ss' is read in the
      // database's timezone (UTC) rather than the shop's, which slid the window
      // by the local offset and pulled shifts from the neighbouring week.
      // Sending full instants pins it to the actual Monday-to-Monday week.
      const weekStart = new Date(`${weekKey}T00:00:00`);
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekEnd.getDate() + 7);
      const mondayStart = weekStart.toISOString();
      const nextMondayStr = weekEnd.toISOString();

      const { data: entries, error } = await supabase
        .from('time_clock_entries')
        .select(
          'id, employee_id, tip_employee_id, employee_name, clock_in, clock_out, time_clock_breaks(id, break_start, break_end, is_paid)'
        )
        .eq('tenant_id', tenant.id)
        .gte('clock_in', mondayStart)
        .lt('clock_in', nextMondayStr)
        .order('clock_in', { ascending: true });

      if (error) throw error;

      // Build lookup maps for tip-eligible employees only
      const eligible = employees.filter(isEmployeeTipEligible);
      const byTipId = new Map(eligible.map((e) => [e.id, e]));
      const byAccountId = new Map(eligible.filter((e) => e.user_profile_id).map((e) => [e.user_profile_id, e]));

      const hoursMap = new Map<string, ImportedHours>();
      const unmatchedMap = new Map<string, UnmatchedEntry>();
      let skipped = 0;

      for (const entry of (entries || []) as TimeclockEntry[]) {
        if (!entry.clock_out) {
          skipped++;
          continue;
        }

        // Resolve to a tip employee
        let tipEmp: TipEmployee | undefined;
        if (entry.tip_employee_id) {
          tipEmp = byTipId.get(entry.tip_employee_id);
        }
        if (!tipEmp && entry.employee_id) {
          tipEmp = byAccountId.get(entry.employee_id);
        }

        const netHours = calcNetHoursFromEntry(entry);

        if (tipEmp) {
          const existing = hoursMap.get(tipEmp.id);
          if (existing) {
            existing.totalHours += netHours;
            existing.entryCount += 1;
          } else {
            hoursMap.set(tipEmp.id, {
              tipEmployeeId: tipEmp.id,
              tipEmployeeName: tipEmp.name,
              totalHours: netHours,
              entryCount: 1,
              matched: true,
            });
          }
        } else {
          const name = entry.employee_name || 'Unknown';
          const existing = unmatchedMap.get(name);
          if (existing) {
            existing.totalHours += netHours;
            existing.entryCount += 1;
          } else {
            unmatchedMap.set(name, { employeeName: name, totalHours: netHours, entryCount: 1 });
          }
        }
      }

      setImportPreviewData(Array.from(hoursMap.values()));
      setImportUnmatched(Array.from(unmatchedMap.values()));
      setImportSkippedCount(skipped);
    } catch (error: unknown) {
      toast({ title: 'Error loading timeclock data', description: getErrorMessage(error), variant: 'destructive' });
      setImportDialogOpen(false);
    } finally {
      setImportLoading(false);
    }
  };

  const confirmImport = async () => {
    if (!tenant?.id) return;
    const matched = importPreviewData.filter((d) => d.matched);
    if (matched.length === 0) return;

    setImportConfirming(true);
    try {
      for (const item of matched) {
        const { data: existing } = await supabase
          .from('tip_employee_hours')
          .select('id')
          .eq('tenant_id', tenant.id)
          .eq('employee_id', item.tipEmployeeId)
          .eq('week_key', weekKey)
          .maybeSingle();

        if (existing) {
          const { error } = await supabase
            .from('tip_employee_hours')
            .update({ hours: item.totalHours, updated_at: new Date().toISOString() })
            .eq('id', existing.id)
            .eq('tenant_id', tenant.id);
          if (error) throw error;
        } else {
          const { error } = await supabase.from('tip_employee_hours').insert({
            tenant_id: tenant.id,
            employee_id: item.tipEmployeeId,
            week_key: weekKey,
            hours: item.totalHours,
          });
          if (error) throw error;
        }
      }

      toast({ title: `Imported hours for ${matched.length} ${matched.length === 1 ? 'employee' : 'employees'}` });
      setImportDialogOpen(false);
      setApprovalStatus(null);
      loadWeekData();
    } catch (error: unknown) {
      toast({ title: 'Error importing hours', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setImportConfirming(false);
    }
  };

  // --- Exports ---

  const approveWeek = async () => {
    if (!tenant?.id || approving) return;
    setApproving(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Please sign in again');
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` };
      const request = async (action: 'calculate' | 'approve', body: object) => {
        const response = await fetch(`/api/tip-payouts/${action}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Tip approval failed');
        return result;
      };
      const calculation = await request('calculate', { tenantId: tenant.id, weekKey });
      if (
        Math.abs(calculation.cashTips - cashTotal) > 0.005 ||
        Math.abs(calculation.ccTips - ccTotal) > 0.005 ||
        Math.abs(calculation.totalHours - totalTeamHours) > 0.005
      ) {
        throw new Error('Save and refresh this week before approving its tip payout.');
      }
      await request('approve', {
        tenantId: tenant.id,
        weekKey,
        distributionMethod: 'hours',
        cashTips: calculation.cashTips,
        ccTips: calculation.ccTips,
        totalPool: calculation.totalPool,
        totalHours: calculation.totalHours,
        hourlyRate: calculation.hourlyRate,
        employees: calculation.employees,
      });
      setApprovalStatus('approved');
      toast({ title: 'Weekly tip payout approved', description: 'Team members can now see their amount.' });
    } catch (error: unknown) {
      toast({ title: 'Approval failed', description: getErrorMessage(error), variant: 'destructive' });
      await loadWeekData(true);
    } finally {
      setApproving(false);
    }
  };

  const sendStatements = async () => {
    if (!tenant?.id || sendingStatements) return;
    setSendingStatements(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Please sign in again');
      const response = await fetch('/api/tip-payouts/send-statements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ tenantId: tenant.id, weekKey, companyName }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to send statements');
      const skippedNote = result.skipped?.length > 0 ? ` ${result.skipped.length} skipped (no email on file).` : '';
      const failedNote = result.failed?.length > 0 ? ` ${result.failed.length} failed to send.` : '';
      toast({
        title: `Sent ${result.sent} statement${result.sent === 1 ? '' : 's'}`,
        description: (skippedNote + failedNote).trim() || undefined,
        variant: result.failed?.length > 0 ? 'destructive' : undefined,
      });
    } catch (error: unknown) {
      toast({ title: 'Failed to send statements', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSendingStatements(false);
    }
  };

  const exportCSV = () => {
    // Tip distribution docs list tip-eligible staff only
    const csvContent = buildCsvContent({ weekRange, employeeHours: eligibleEmployeeHours, hourlyRate, totalPool });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tip-payout-${weekKey}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const exportPDF = () => {
    const html = buildWeeklyPdfHtml({
      companyName,
      weekRange,
      cashTotal,
      ccTotal,
      ccAfterFee,
      totalPool,
      totalTeamHours,
      hourlyRate,
      employeeHours: eligibleEmployeeHours,
    });
    const printWindow = window.open('', '_blank');
    if (printWindow) {
      printWindow.document.write(html);
      printWindow.document.close();
    }
  };

  const exportHistorical = async () => {
    if (!tenant?.id || !historyStartDate || !historyEndDate) {
      toast({ title: 'Please select start and end dates', variant: 'destructive' });
      return;
    }
    const exportWindow = window.open('', '_blank');
    if (!exportWindow) {
      toast({ title: 'Please allow popups to export', variant: 'destructive' });
      return;
    }
    exportWindow.document.write(buildLoadingHtml());

    setExportingHistory(true);
    try {
      const QUERY_TIMEOUT = 15000;

      const weeklyPromise = supabase
        .from('tip_weekly_data')
        .select('*')
        .eq('tenant_id', tenant.id)
        .gte('week_key', historyStartDate)
        .lte('week_key', historyEndDate)
        .order('week_key');
      const { data: weeklyData, error: weeklyError } = await Promise.race([
        weeklyPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Query timeout - please try again')), QUERY_TIMEOUT)
        ),
      ]);
      if (weeklyError) throw weeklyError;

      const hoursPromise = supabase
        .from('tip_employee_hours')
        .select('*, tip_employees(id, name)')
        .eq('tenant_id', tenant.id)
        .gte('week_key', historyStartDate)
        .lte('week_key', historyEndDate)
        .order('week_key');
      const { data: hoursData, error: hoursError } = await Promise.race([
        hoursPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Query timeout - please try again')), QUERY_TIMEOUT)
        ),
      ]);
      if (hoursError) throw hoursError;

      // Special events are a separate, date-scoped tip pool (not keyed by
      // week) -- merged into the same report per the shop's own request,
      // rather than shown as a second, competing number.
      const eventsPromise = supabase
        .from('special_events')
        .select('*')
        .eq('tenant_id', tenant.id)
        .gte('event_date', historyStartDate)
        .lte('event_date', historyEndDate)
        .order('event_date');
      const { data: specialEvents, error: eventsError } = await Promise.race([
        eventsPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Query timeout - please try again')), QUERY_TIMEOUT)
        ),
      ]);
      if (eventsError) throw eventsError;

      let specialEventHours: any[] = [];
      let specialEventApprovals: any[] = [];
      if (specialEvents?.length) {
        const eventIds = specialEvents.map((e) => e.id);
        const eventHoursPromise = supabase
          .from('special_event_hours')
          .select('*, tip_employees(id, name)')
          .in('event_id', eventIds);
        const { data: eventHoursData, error: eventHoursError } = await Promise.race([
          eventHoursPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Query timeout - please try again')), QUERY_TIMEOUT)
          ),
        ]);
        if (eventHoursError) throw eventHoursError;
        specialEventHours = eventHoursData || [];

        // Use the server's canonical, rounding-remainder-correct payouts
        // when an event has been approved, rather than recomputing
        // hours*rate here (which can disagree by a cent from what was
        // actually approved and emailed -- see POST /api/special-events/approve).
        const eventApprovalsPromise = supabase
          .from('special_event_payout_approvals')
          .select('event_id, status, employee_payouts')
          .in('event_id', eventIds);
        const { data: eventApprovalsData, error: eventApprovalsError } = await Promise.race([
          eventApprovalsPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Query timeout - please try again')), QUERY_TIMEOUT)
          ),
        ]);
        if (eventApprovalsError) throw eventApprovalsError;
        specialEventApprovals = eventApprovalsData || [];
      }

      if (!weeklyData?.length && !specialEvents?.length) {
        exportWindow.close();
        toast({ title: 'No data found in selected date range', variant: 'destructive' });
        setExportingHistory(false);
        return;
      }

      const startRange = new Date(historyStartDate + 'T00:00:00').toLocaleDateString('en-US');
      const endRange = new Date(historyEndDate + 'T00:00:00').toLocaleDateString('en-US');

      if (historyExportType === 'group') {
        const html = buildHistoricalGroupHtml({
          startRange,
          endRange,
          weeklyData,
          hoursData,
          allEmployees,
          specialEvents,
          specialEventHours,
          specialEventApprovals,
        });
        exportWindow.document.open();
        exportWindow.document.write(html);
        exportWindow.document.close();
        toast({ title: 'Historical report ready!' });
      } else {
        if (!historySelectedEmployee) {
          exportWindow.close();
          toast({ title: 'Please select an employee', variant: 'destructive' });
          setExportingHistory(false);
          return;
        }
        const employee = allEmployees.find((e) => e.id === historySelectedEmployee);
        const html = buildHistoricalIndividualHtml({
          employeeName: employee?.name || 'Employee',
          startRange,
          endRange,
          weeklyData,
          hoursData,
          employeeId: historySelectedEmployee,
          allEmployees,
          specialEvents,
          specialEventHours,
          specialEventApprovals,
        });
        exportWindow.document.open();
        exportWindow.document.write(html);
        exportWindow.document.close();
        toast({ title: `${employee?.name}'s history ready!` });
      }
    } catch (error: unknown) {
      console.error('Export error:', error);
      exportWindow.close();
      toast({ title: 'Error exporting history', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setExportingHistory(false);
    }
  };

  // --- Computed values ---

  const cashTotal = cashEntries.reduce((a, b) => a + (parseFloat(String(b)) || 0), 0);
  const ccTotal = ccEntries.reduce((a, b) => a + (parseFloat(String(b)) || 0), 0);
  const ccAfterFee = ccTotal * (1 - CC_FEE_RATE);
  const totalPool = cashTotal + ccAfterFee;
  const tipEligibleEmployees = employees.filter(isEmployeeTipEligible);
  // Hours can be logged for ALL hourly staff (tipped or not), but only
  // tip-eligible hours enter the pool math — matching the server-side
  // calculation in /api/tip-payouts/calculate.
  const tipEligibleNames = new Set(tipEligibleEmployees.map((e) => e.name));
  const eligibleEmployeeHours = Object.fromEntries(
    Object.entries(employeeHours).filter(([name, hours]) => tipEligibleNames.has(name) && hours > 0)
  );
  const totalTeamHours = Object.values(eligibleEmployeeHours).reduce((a, b) => a + b, 0);
  const hourlyRate = totalTeamHours > 0 ? totalPool / totalTeamHours : 0;
  const weekRange = getWeekRange(weekKey);

  // --- Loading state ---

  if (loading) {
    return <CoffeeLoader fullScreen text="Loading tip data..." />;
  }

  // --- Render ---

  return (
    <div className="min-h-screen" style={{ backgroundColor: colors.cream }}>
      <TipPayoutHeader
        colors={colors}
        displayName={displayName || ''}
        orgName={orgName}
        isChildLocation={isChildLocation}
        allEmployees={allEmployees}
        newEmployeeName={newEmployeeName}
        onNewEmployeeNameChange={setNewEmployeeName}
        newEmployeeEmail={newEmployeeEmail}
        onNewEmployeeEmailChange={setNewEmployeeEmail}
        onAddEmployee={addEmployee}
        addingEmployee={addingEmployee}
        showInactive={showInactive}
        onToggleShowInactive={() => setShowInactive(!showInactive)}
        onToggleEmployeeActive={toggleEmployeeActive}
        onToggleTipEligible={toggleTipEligible}
        onUpdateEmployeeEmail={updateEmployeeEmail}
        onUpdateEmployeeTerminationDate={updateEmployeeTerminationDate}
        dialogOpen={manageDialogOpen}
        onDialogOpenChange={(open) => {
          setManageDialogOpen(open);
          if (open) loadEmployees();
        }}
      />

      <div className="max-w-4xl mx-auto px-4 pt-4">
        <ModuleIntroNudge
          moduleId="tip-payout"
          icon={<Users className="w-5 h-5" />}
          message="Calculate fair tip splits based on hours worked. Enter daily tips, verify hours, and generate payout summaries for your team."
        />
      </div>

      <main className="max-w-4xl mx-auto p-4 space-y-4">
        <Card style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}>
          <CardContent className="p-5 space-y-6">
            <DailyTipsEntry
              colors={colors}
              weekKey={weekKey}
              onWeekKeyChange={setWeekKey}
              weekRange={weekRange}
              cashEntries={cashEntries}
              ccEntries={ccEntries}
              onCashEntryChange={(i, val) => {
                const newEntries = [...cashEntries];
                newEntries[i] = val;
                setCashEntries(newEntries);
              }}
              onCcEntryChange={(i, val) => {
                const newEntries = [...ccEntries];
                newEntries[i] = val;
                setCcEntries(newEntries);
              }}
              cashTotal={cashTotal}
              ccTotal={ccTotal}
              ccAfterFee={ccAfterFee}
              onSaveTips={saveTips}
              savingTips={savingTips}
              onMoveWeek={canDelete ? () => setMoveWeekDialogOpen(true) : undefined}
              hasData={cashTotal > 0 || ccTotal > 0 || Object.keys(employeeHours).length > 0}
            />

            {employees.length === 0 ? (
              <div className="text-center py-10 space-y-3">
                <Users className="w-10 h-10 mx-auto" style={{ color: colors.brownLight }} />
                <h3 className="text-lg font-semibold" style={{ color: colors.brown }}>
                  No team members yet
                </h3>
                <p className="text-sm max-w-sm mx-auto" style={{ color: colors.brownLight }}>
                  Add your tip-eligible employees to start tracking hours and calculating payouts.
                </p>
                <Button
                  onClick={() => setManageDialogOpen(true)}
                  style={{ backgroundColor: colors.gold, color: colors.white }}
                >
                  <Users className="w-4 h-4 mr-2" />
                  Add Employees
                </Button>
              </div>
            ) : (
              <>
                <EmployeeHoursEntry
                  colors={colors}
                  employees={employees}
                  employeeHours={employeeHours}
                  employeePtoHours={employeePtoHours}
                  ptoHoursInput={ptoHoursInput}
                  onPtoHoursInputChange={setPtoHoursInput}
                  hourlyRate={hourlyRate}
                  selectedEmployee={selectedEmployee}
                  onSelectedEmployeeChange={(name) => {
                    setSelectedEmployee(name);
                    setHoursInput('');
                    setMinutesInput('');
                    setPtoHoursInput('');
                  }}
                  hoursInput={hoursInput}
                  minutesInput={minutesInput}
                  onHoursInputChange={setHoursInput}
                  onMinutesInputChange={setMinutesInput}
                  onAddHours={addHours}
                  savingHours={savingHours}
                  onEditEmployee={editEmployee}
                  onDeleteEmployee={deleteHours}
                  canDelete={canDelete}
                  onAddNewEmployee={() => setManageDialogOpen(true)}
                  onImportFromTimeclock={handleImportClick}
                />

                <PayoutSummary
                  colors={colors}
                  calculation={{ cashTotal, ccTotal, ccAfterFee, totalPool, totalTeamHours, hourlyRate, weekRange }}
                  hasData={Object.keys(employeeHours).length > 0}
                  onExportCSV={exportCSV}
                  onExportPDF={exportPDF}
                />
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    onClick={approveWeek}
                    disabled={approving || approvalStatus === 'approved' || totalTeamHours <= 0 || totalPool <= 0}
                  >
                    {approving ? 'Approving...' : approvalStatus === 'approved' ? 'Approved' : 'Approve weekly payout'}
                  </Button>
                  {approvalStatus === 'approved' && (
                    <Button variant="outline" onClick={sendStatements} disabled={sendingStatements}>
                      {sendingStatements ? 'Sending...' : 'Email statements'}
                    </Button>
                  )}
                  <span className="text-sm" style={{ color: colors.brownLight }}>
                    {approvalStatus === 'approved'
                      ? 'Visible to linked staff accounts'
                      : 'Staff see an amount only after approval'}
                  </span>
                </div>

                <TeamHoursVerify
                  colors={colors}
                  teamHoursCheck={teamHoursCheck}
                  teamMinutesCheck={teamMinutesCheck}
                  onTeamHoursChange={setTeamHoursCheck}
                  onTeamMinutesChange={setTeamMinutesCheck}
                  onVerify={verifyTeamHours}
                  hoursVerifyResult={hoursVerifyResult}
                />

                <HistoricalExport
                  colors={colors}
                  allEmployees={allEmployees}
                  employees={employees}
                  historyStartDate={historyStartDate}
                  historyEndDate={historyEndDate}
                  historyExportType={historyExportType}
                  historySelectedEmployee={historySelectedEmployee}
                  onStartDateChange={setHistoryStartDate}
                  onEndDateChange={setHistoryEndDate}
                  onExportTypeChange={setHistoryExportType}
                  onSelectedEmployeeChange={setHistorySelectedEmployee}
                  onExportHistorical={exportHistorical}
                  exportingHistory={exportingHistory}
                />
              </>
            )}
          </CardContent>
        </Card>

        <Card style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}>
          <CardContent className="p-5">
            <SpecialEvents
              colors={colors}
              tenantId={tenant?.id || ''}
              companyName={companyName}
              allEmployees={allEmployees}
              canDelete={canDelete}
            />
          </CardContent>
        </Card>
      </main>

      <TimeclockImportDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        previewData={importPreviewData}
        unmatchedEntries={importUnmatched}
        skippedCount={importSkippedCount}
        loading={importLoading}
        confirming={importConfirming}
        onConfirm={confirmImport}
        colors={colors}
      />

      {tenant?.id && (
        <MoveWeekDialog
          open={moveWeekDialogOpen}
          onOpenChange={setMoveWeekDialogOpen}
          tenantId={tenant.id}
          currentWeekKey={weekKey}
          onMoveComplete={(newWeekKey) => {
            setWeekKey(newWeekKey);
            loadWeekData();
          }}
          colors={colors}
        />
      )}
    </div>
  );
}
