import { SupervisorDeposit } from '@/components/supervisor/ShiftDuties';
import { getErrorMessage } from '@/lib/utils';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { supabase, queryKeys } from '@/lib/supabase-queries';
import { useAppResume } from '@/hooks/use-app-resume';
import { useLocationChange } from '@/hooks/use-location-change';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { DatePickerField } from '@/components/ui/date-picker-field';
import { CoffeeLoader } from '@/components/CoffeeLoader';
import { useToast } from '@/hooks/use-toast';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { showDeleteUndoToast } from '@/hooks/use-delete-with-undo';
import { colors } from '@/lib/colors';
import { ModuleIntroNudge } from '@/components/onboarding/ModuleIntroNudge';
import { DollarSign } from 'lucide-react';
import {
  type CashEntry,
  type FormData,
  formatDate,
  formatDateDisplay,
  getDefaultFormData,
  exportCashDepositDayPdf,
} from './deposit-utils';
import { DepositForm } from './DepositForm';
import { DepositHistory } from './DepositHistory';
import { DepositSummary } from './DepositSummary';
import GrowthTracker from './GrowthTracker';
import { daysBetween, precedingRange, reportRange, shiftReportDate, type ReportPeriod } from './report-period';

export default function CashDeposit() {
  const { hasRole, tenant } = useAuth();
  return hasRole('manager') ? <ManagerCashDeposit /> : <SupervisorDeposit key={tenant?.id} />;
}

function ManagerCashDeposit() {
  const { profile: _profile, tenant, branding, primaryTenant } = useAuth();
  const { toast } = useToast();
  const { confirm, ConfirmDialog } = useConfirmDialog();
  const queryClient = useQueryClient();

  // Location-aware branding
  const isChildLocation = !!tenant?.parent_tenant_id;
  const displayName = isChildLocation ? tenant?.name : branding?.company_name || tenant?.name || 'Erwin Mills Coffee';
  const orgName = primaryTenant?.name || branding?.company_name || '';
  const today = new Date().toLocaleDateString('en-CA');

  const [entries, setEntries] = useState<CashEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editingEntry, setEditingEntry] = useState<CashEntry | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [showAdjustments, setShowAdjustments] = useState(false);
  const [showGrowthTracker, setShowGrowthTracker] = useState(false);
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('year');
  const [dateRange, setDateRange] = useState(() => reportRange('year', today));
  const [comparisonMode, setComparisonMode] = useState<'previous' | 'q1' | 'q2' | 'q3' | 'q4' | 'custom' | 'none'>(
    'previous'
  );
  const [customComparison, setCustomComparison] = useState(() => reportRange('q1', today));
  const [showPeriodControls, setShowPeriodControls] = useState(false);
  const [comparisonStats, setComparisonStats] = useState<{ gross: number; average: number; days: number } | null>(null);
  const [recentPace, setRecentPace] = useState<{
    gross: number;
    days: number;
    priorGross: number;
    priorDays: number;
  } | null>(null);
  const loadSequence = useRef(0);

  // Persist form data to sessionStorage so it survives React Query refetches
  const formStorageKey = `cash-deposit-form-${tenant?.id || 'default'}`;
  const [formData, setFormData, clearFormData] = usePersistedState<FormData>(formStorageKey, {
    drawer_date: today,
    gross_revenue: '0.00',
    starting_drawer: '200.00',
    actual_deposit: '0.00',
    cash_sales: '0.00',
    tip_pool: '0.00',
    owner_tips: '0.00',
    pay_in: '0.00',
    pay_out: '0.00',
    cash_refund: '0.00',
    transaction_count: '',
    notes: '',
    flagged: false,
  });
  const [ownerTipsEnabled, setOwnerTipsEnabled] = useState(true);
  const [ownerTipsLoaded, setOwnerTipsLoaded] = useState(false);
  const [drawerDefault, setDrawerDefault] = useState(200);

  // Load owner_tips_enabled setting from overhead_settings (tenant-scoped)
  useEffect(() => {
    const loadOwnerTipsSetting = async () => {
      if (!tenant?.id) return;
      try {
        const { data, error } = await supabase
          .from('overhead_settings')
          .select('owner_tips_enabled')
          .eq('tenant_id', tenant.id)
          .limit(1)
          .maybeSingle();
        if (!error && data !== null) {
          setOwnerTipsEnabled(data.owner_tips_enabled !== false);
        }
        setOwnerTipsLoaded(true);
      } catch (err) {
        console.error('Error loading owner tips setting:', err);
        setOwnerTipsLoaded(true);
      }
    };
    loadOwnerTipsSetting();
  }, [tenant?.id]);

  // Load per-location starting drawer default
  useEffect(() => {
    const loadDrawerDefault = async () => {
      if (!tenant?.id) return;
      try {
        const { data, error } = await supabase
          .from('tenants')
          .select('starting_drawer_default')
          .eq('id', tenant.id)
          .maybeSingle();
        if (!error && data?.starting_drawer_default != null) {
          const val = parseFloat(data.starting_drawer_default);
          setDrawerDefault(val);
          // Update form if it still has the old hardcoded default
          setFormData((prev) => {
            if (prev.starting_drawer === '200.00' && val !== 200) {
              return { ...prev, starting_drawer: val.toFixed(2) };
            }
            return prev;
          });
        }
      } catch (err) {
        console.error('Error loading drawer default:', err);
      }
    };
    loadDrawerDefault();
  }, [tenant?.id]);

  // Save owner_tips_enabled setting when toggled (tenant-scoped)
  const toggleOwnerTips = async () => {
    if (!tenant?.id || !ownerTipsLoaded) return;
    const newValue = !ownerTipsEnabled;
    setOwnerTipsEnabled(newValue);
    try {
      const { data: existing } = await supabase
        .from('overhead_settings')
        .select('id')
        .eq('tenant_id', tenant.id)
        .limit(1)
        .maybeSingle();
      if (existing?.id) {
        await supabase.from('overhead_settings').update({ owner_tips_enabled: newValue }).eq('id', existing.id);
      } else {
        await supabase.from('overhead_settings').insert({ tenant_id: tenant.id, owner_tips_enabled: newValue });
      }
    } catch (err) {
      console.error('Error saving owner tips setting:', err);
    }
  };

  const loadEntries = useCallback(async () => {
    const sequence = ++loadSequence.current;
    if (!tenant?.id) {
      setLoading(false);
      return;
    }

    try {
      if (dateRange.start > dateRange.end) {
        setEntries([]);
        setComparisonStats(null);
        return;
      }
      setLoading(true);
      setComparisonStats(null);
      setRecentPace(null);
      const completedDay = shiftReportDate(today, -1);
      const recentStart = shiftReportDate(completedDay, -29);
      const priorStart = shiftReportDate(recentStart, -30);
      const comparison =
        comparisonMode === 'none'
          ? null
          : comparisonMode === 'custom'
            ? customComparison
            : comparisonMode === 'previous'
              ? dateRange.start <= today
                ? precedingRange({ start: dateRange.start, end: dateRange.end > today ? today : dateRange.end })
                : null
              : reportRange(comparisonMode, `${dateRange.start.slice(0, 4)}-12-01`);
      let query = supabase
        .from('cash_activity')
        .select('*')
        .eq('tenant_id', tenant.id)
        .gte('drawer_date', dateRange.start)
        .lte('drawer_date', dateRange.end);

      if (!showArchived) {
        query = query.or('archived.is.null,archived.eq.false');
      }

      const { data, error } = await query.order('drawer_date', { ascending: false });

      if (error) throw error;
      if (sequence !== loadSequence.current) return;
      setEntries(data || []);
      const { data: paceRows, error: paceError } = await supabase
        .from('cash_activity')
        .select('drawer_date,gross_revenue,excluded_from_average')
        .eq('tenant_id', tenant.id)
        .gte('drawer_date', priorStart)
        .lte('drawer_date', completedDay);
      if (paceError) throw paceError;
      if (sequence !== loadSequence.current) return;
      const recent = (paceRows || []).filter((row) => row.drawer_date >= recentStart && !row.excluded_from_average);
      const prior30 = (paceRows || []).filter((row) => row.drawer_date < recentStart && !row.excluded_from_average);
      setRecentPace({
        gross: recent.reduce((sum, row) => sum + Number(row.gross_revenue || 0), 0),
        days: recent.length,
        priorGross: prior30.reduce((sum, row) => sum + Number(row.gross_revenue || 0), 0),
        priorDays: prior30.length,
      });
      if (!comparison) {
        setComparisonStats(null);
        return;
      }
      if (comparison.start > comparison.end) return;
      const previous = supabase
        .from('cash_activity')
        .select('gross_revenue,excluded_from_average')
        .eq('tenant_id', tenant.id)
        .gte('drawer_date', comparison.start)
        .lte('drawer_date', comparison.end);
      const { data: prior, error: priorError } = await previous;
      if (priorError) throw priorError;
      if (sequence === loadSequence.current) {
        const included = (prior || []).filter((row) => !row.excluded_from_average);
        setComparisonStats(
          prior?.length
            ? {
                gross: prior.reduce((sum, row) => sum + Number(row.gross_revenue || 0), 0),
                days: included.length,
                average: included.length
                  ? included.reduce((sum, row) => sum + Number(row.gross_revenue || 0), 0) / included.length
                  : 0,
              }
            : null
        );
      }
    } catch (error: unknown) {
      console.error('Error loading entries:', error);
      if (sequence !== loadSequence.current) return;
      toast({
        title: 'Error loading entries',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [tenant?.id, dateRange, comparisonMode, customComparison, showArchived, toast, today]);

  useEffect(() => {
    loadEntries();
  }, [loadEntries]);

  // Refresh data when app resumes from background (iPad multitasking)
  useAppResume(() => {
    if (tenant?.id) {
      console.log('[CashDeposit] Refreshing data after app resume');
      loadEntries();
    }
  }, [tenant?.id, loadEntries]);

  // Refresh data when location changes
  useLocationChange(() => {
    console.log('[CashDeposit] Refreshing data after location change');
    loadEntries();
  }, [loadEntries]);

  useEffect(() => {
    if (editingEntry) {
      const fmt2 = (v: number | null | undefined) => (v != null ? v.toFixed(2) : '0.00');
      setFormData({
        drawer_date: editingEntry.drawer_date,
        gross_revenue: fmt2(editingEntry.gross_revenue),
        starting_drawer:
          editingEntry.starting_drawer != null ? editingEntry.starting_drawer.toFixed(2) : drawerDefault.toFixed(2),
        actual_deposit: fmt2(editingEntry.actual_deposit),
        cash_sales: fmt2(editingEntry.cash_sales),
        tip_pool: fmt2(editingEntry.tip_pool),
        owner_tips: fmt2(editingEntry.owner_tips),
        pay_in: fmt2(editingEntry.pay_in),
        pay_out: fmt2(editingEntry.pay_out),
        cash_refund: fmt2(editingEntry.cash_refund),
        transaction_count: editingEntry.transaction_count != null ? String(editingEntry.transaction_count) : '',
        notes: editingEntry.notes || '',
        flagged: editingEntry.flagged || false,
      });
      // Auto-expand adjustments if any adjustment field has a non-zero value
      const hasAdjustments =
        (editingEntry.tip_pool || 0) !== 0 ||
        (editingEntry.cash_refund || 0) !== 0 ||
        (editingEntry.pay_in || 0) !== 0 ||
        (editingEntry.pay_out || 0) !== 0 ||
        (editingEntry.owner_tips || 0) !== 0;
      if (hasAdjustments) setShowAdjustments(true);
    }
  }, [editingEntry]);

  const updateField = (field: string, value: string | boolean) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const calculatedDeposit = () => {
    const cashSales = parseFloat(formData.cash_sales) || 0;
    const tipPool = parseFloat(formData.tip_pool) || 0;
    const ownerTips = ownerTipsEnabled && ownerTipsLoaded ? parseFloat(formData.owner_tips) || 0 : 0;
    const payIn = parseFloat(formData.pay_in) || 0;
    const payOut = parseFloat(formData.pay_out) || 0;
    const cashRefund = parseFloat(formData.cash_refund) || 0;
    const startingDrawer = parseFloat(formData.starting_drawer) || drawerDefault;
    return cashSales - tipPool - ownerTips - payOut + payIn - cashRefund - (drawerDefault - startingDrawer);
  };

  const difference = () => {
    const actual = parseFloat(formData.actual_deposit) || 0;
    return actual - calculatedDeposit();
  };

  const netCash = () => {
    const actualDeposit = parseFloat(formData.actual_deposit) || 0;
    const payIn = parseFloat(formData.pay_in) || 0;
    return actualDeposit - payIn;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenant?.id || !ownerTipsLoaded) return;

    setSaving(true);

    const data = {
      tenant_id: tenant.id,
      drawer_date: formData.drawer_date,
      gross_revenue: parseFloat(formData.gross_revenue) || 0,
      starting_drawer: parseFloat(formData.starting_drawer) || 200,
      actual_deposit: parseFloat(formData.actual_deposit) || 0,
      cash_sales: parseFloat(formData.cash_sales) || 0,
      tip_pool: parseFloat(formData.tip_pool) || 0,
      owner_tips: ownerTipsEnabled && ownerTipsLoaded ? parseFloat(formData.owner_tips) || 0 : 0,
      pay_in: parseFloat(formData.pay_in) || 0,
      pay_out: parseFloat(formData.pay_out) || 0,
      cash_refund: parseFloat(formData.cash_refund) || 0,
      // ?? '' guards against a form persisted in sessionStorage before this field existed
      transaction_count:
        (formData.transaction_count ?? '').trim() !== '' ? parseInt(formData.transaction_count, 10) || 0 : null,
      notes: formData.notes,
      flagged: formData.flagged,
    };

    try {
      if (editingEntry) {
        const { error } = await supabase.from('cash_activity').update(data).eq('id', editingEntry.id);
        if (error) throw error;
        toast({ title: 'Entry updated successfully' });
      } else {
        const { error } = await supabase.from('cash_activity').upsert(data, { onConflict: 'tenant_id,drawer_date' });
        if (error) throw error;
        toast({ title: 'Entry saved successfully' });
      }

      const savedDate = formData.drawer_date;
      resetForm(savedDate);
      loadEntries();
      queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
    } catch (error: unknown) {
      toast({
        title: 'Error saving entry',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const resetForm = (savedDate?: string) => {
    // After saving, advance to the next day; otherwise reset to today
    let nextDate = today;
    if (savedDate) {
      const d = new Date(savedDate + 'T00:00:00');
      d.setDate(d.getDate() + 1);
      nextDate = d.toISOString().split('T')[0];
    }
    // Clear persisted form state after successful save
    clearFormData();
    setFormData(getDefaultFormData(nextDate, drawerDefault));
    setEditingEntry(null);
  };

  const handleDelete = async (entry: CashEntry) => {
    if (
      !(await confirm({
        title: `Delete entry for ${formatDate(entry.drawer_date)}?`,
        description: 'This cannot be undone.',
        confirmLabel: 'Delete',
        variant: 'destructive',
      }))
    )
      return;

    try {
      const { error } = await supabase.from('cash_activity').delete().eq('id', entry.id);

      if (error) throw error;
      showDeleteUndoToast({
        itemName: `Entry for ${formatDate(entry.drawer_date)}`,
        undo: { type: 'reinsert', table: 'cash_activity', data: { ...entry } },
        onReload: () => {
          loadEntries();
          queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
        },
      });
      loadEntries();
      queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
    } catch (error: unknown) {
      toast({
        title: 'Error deleting entry',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    }
  };

  const handleToggleFlag = async (entry: CashEntry) => {
    try {
      const { error } = await supabase.from('cash_activity').update({ flagged: !entry.flagged }).eq('id', entry.id);

      if (error) throw error;
      loadEntries();
    } catch (error: unknown) {
      toast({
        title: 'Error updating flag',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    }
  };

  const handleToggleExcluded = async (entry: CashEntry) => {
    try {
      const { error } = await supabase
        .from('cash_activity')
        .update({ excluded_from_average: !entry.excluded_from_average })
        .eq('id', entry.id);

      if (error) throw error;
      loadEntries();
      queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
    } catch (error: unknown) {
      toast({
        title: 'Error updating exclusion',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    }
  };

  const handleExportPdf = (entry: CashEntry) => {
    const companyName = branding?.company_name || tenant?.name || 'Cash Deposit Report';
    const locationName = isChildLocation ? displayName : undefined;
    exportCashDepositDayPdf({
      companyName,
      locationName,
      entry,
      ownerTipsEnabled: ownerTipsEnabled && ownerTipsLoaded,
      drawerDefault,
    });
  };

  const exportToCSV = () => {
    const headers = [
      'Date',
      'Gross Revenue',
      'Starting Drawer',
      'Cash Sales',
      'Tip Pool',
      'Owner Tips',
      'Pay In',
      'Pay Out',
      'Cash Refund',
      'Actual Deposit',
      'Calculated Deposit',
      'Difference',
      'Net Cash',
      'Notes',
    ];

    const rows = entries
      .sort((a, b) => a.drawer_date.localeCompare(b.drawer_date))
      .map((e) => [
        e.drawer_date,
        e.gross_revenue || 0,
        e.starting_drawer || 200,
        e.cash_sales || 0,
        e.tip_pool || 0,
        e.owner_tips || 0,
        e.pay_in || 0,
        e.pay_out || 0,
        e.cash_refund || 0,
        e.actual_deposit || 0,
        e.calculated_deposit || 0,
        ((e.actual_deposit || 0) - (e.calculated_deposit || 0)).toFixed(2),
        ((e.actual_deposit || 0) - (e.pay_in || 0)).toFixed(2),
        `"${(e.notes || '').replace(/"/g, '""')}"`,
      ]);

    const csvContent = [
      `${tenant?.name || 'Cash Activity'} - Cash Activity Report`,
      `Date Range: ${dateRange.start} to ${dateRange.end}`,
      '',
      headers.join(','),
      ...rows.map((r) => r.join(',')),
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !tenant?.id) return;

    try {
      // Dynamic import - only loads ExcelJS when user imports a file (~250KB savings on initial load)
      const ExcelJS = await import('exceljs');
      const arrayBuffer = await file.arrayBuffer();
      const workbook = new ExcelJS.default.Workbook();
      await workbook.xlsx.load(arrayBuffer);
      const worksheet = workbook.worksheets[0];

      const jsonData: any[][] = [];
      worksheet.eachRow((row, rowNumber) => {
        const rowData: any[] = [];
        row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
          rowData[colNumber - 1] = cell.value;
        });
        jsonData[rowNumber - 1] = rowData;
      });

      const parsedEntries: any[] = [];

      let headerIndex = -1;
      for (let i = 0; i < Math.min(10, jsonData.length); i++) {
        const row = jsonData[i];
        if (!row) continue;
        const rowStr = row.map((c: any) => String(c || '').toLowerCase()).join(' ');
        if (
          rowStr.includes('date') &&
          (rowStr.includes('gross') || rowStr.includes('cash') || rowStr.includes('deposit'))
        ) {
          headerIndex = i;
          break;
        }
      }

      if (headerIndex === -1) {
        throw new Error('Could not find header row with Date column');
      }

      const headers = jsonData[headerIndex].map((h: any) =>
        String(h || '')
          .toLowerCase()
          .trim()
      );
      const columnIndexes: Record<string, number> = {};

      headers.forEach((header: string, idx: number) => {
        if (header.includes('date')) columnIndexes.drawer_date = idx;
        if (header.includes('gross')) columnIndexes.gross_revenue = idx;
        if (header.includes('starting') || header === 'drawer') columnIndexes.starting_drawer = idx;
        if (header.includes('cash') && header.includes('sale')) columnIndexes.cash_sales = idx;
        if (header.includes('tip') && header.includes('pool')) columnIndexes.tip_pool = idx;
        if (header.includes('owner') && header.includes('tip')) columnIndexes.owner_tips = idx;
        if (header === 'pay in' || header === 'payin') columnIndexes.pay_in = idx;
        if (header === 'pay out' || header === 'payout') columnIndexes.pay_out = idx;
        if (header.includes('actual') && header.includes('dep')) columnIndexes.actual_deposit = idx;
        if (header.includes('note')) columnIndexes.notes = idx;
      });

      if (columnIndexes.drawer_date === undefined) {
        throw new Error('Could not find Date column');
      }

      for (let i = headerIndex + 1; i < jsonData.length; i++) {
        const row = jsonData[i];
        if (!row || row.length === 0) continue;

        let dateValue = row[columnIndexes.drawer_date];
        if (!dateValue) continue;

        let parsedDate: string | undefined;
        if (dateValue instanceof Date) {
          parsedDate = dateValue.toISOString().split('T')[0];
        } else if (typeof dateValue === 'number') {
          const excelEpoch = new Date(1899, 11, 30);
          const date = new Date(excelEpoch.getTime() + dateValue * 24 * 60 * 60 * 1000);
          parsedDate = date.toISOString().split('T')[0];
        } else {
          const dateObj = new Date(String(dateValue));
          if (!isNaN(dateObj.getTime())) {
            parsedDate = dateObj.toISOString().split('T')[0];
          }
        }

        if (!parsedDate) continue;

        const parseNumber = (idx: number | undefined) => {
          if (idx === undefined) return 0;
          const val = row[idx];
          if (typeof val === 'number') return val;
          const cleaned = String(val).replace(/[$",]/g, '').trim();
          return parseFloat(cleaned) || 0;
        };

        parsedEntries.push({
          tenant_id: tenant.id,
          drawer_date: parsedDate,
          gross_revenue: parseNumber(columnIndexes.gross_revenue),
          starting_drawer: parseNumber(columnIndexes.starting_drawer) || 200,
          cash_sales: parseNumber(columnIndexes.cash_sales),
          tip_pool: parseNumber(columnIndexes.tip_pool),
          owner_tips: parseNumber(columnIndexes.owner_tips),
          pay_in: parseNumber(columnIndexes.pay_in),
          pay_out: parseNumber(columnIndexes.pay_out),
          actual_deposit: parseNumber(columnIndexes.actual_deposit),
          notes: columnIndexes.notes !== undefined ? String(row[columnIndexes.notes] || '') : '',
          flagged: false,
        });
      }

      if (parsedEntries.length === 0) {
        throw new Error('No valid entries found in file');
      }

      const { error } = await supabase
        .from('cash_activity')
        .upsert(parsedEntries, { onConflict: 'tenant_id,drawer_date' });

      if (error) throw error;

      toast({ title: `Imported ${parsedEntries.length} entries` });
      loadEntries();
      queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
    } catch (error: unknown) {
      toast({
        title: 'Import error',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    }

    event.target.value = '';
  };

  // Computed summary values
  const totalGross = entries.reduce((sum, e) => sum + (e.gross_revenue || 0), 0);
  const totalDeposits = entries.reduce((sum, e) => sum + (e.actual_deposit || 0), 0);
  const totalVariance = entries.reduce((sum, e) => sum + ((e.actual_deposit || 0) - (e.calculated_deposit || 0)), 0);

  const includedEntries = entries.filter((e) => !e.excluded_from_average);
  const excludedCount = entries.length - includedEntries.length;
  const avgDailyRevenue =
    includedEntries.length > 0
      ? includedEntries.reduce((sum, e) => sum + (e.gross_revenue || 0), 0) / includedEntries.length
      : 0;
  const lastRecorded = entries
    .filter((e) => e.drawer_date <= today)
    .reduce((last, e) => (e.drawer_date > last ? e.drawer_date : last), '');
  const daysRemaining = lastRecorded ? Math.max(0, daysBetween(shiftReportDate(lastRecorded, 1), dateRange.end)) : 0;
  const forecastGross =
    dateRange.start <= today &&
    dateRange.end > today &&
    recentPace &&
    recentPace.days >= 21 &&
    lastRecorded &&
    daysBetween(lastRecorded, today) <= 3
      ? totalGross + (recentPace.gross / 30) * daysRemaining
      : null;

  const diff = difference();

  if (loading) {
    return <CoffeeLoader fullScreen text="Loading..." />;
  }

  const currentYear = new Date().getFullYear();
  const archiveYears = [currentYear, currentYear - 1];

  const handleArchiveYear = async (year: number) => {
    if (!tenant?.id) return;
    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;

    const { error } = await supabase
      .from('cash_activity')
      .update({ archived: true })
      .eq('tenant_id', tenant.id)
      .gte('drawer_date', startDate)
      .lte('drawer_date', endDate);

    if (error) {
      toast({ title: 'Error archiving entries', description: getErrorMessage(error), variant: 'destructive' });
    } else {
      toast({ title: `Archived all ${year} entries` });
      loadEntries();
      queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
    }
  };

  const handleRestoreYear = async (year: number) => {
    if (!tenant?.id) return;
    const startDate = `${year}-01-01`;
    const endDate = `${year}-12-31`;

    const { error } = await supabase
      .from('cash_activity')
      .update({ archived: false })
      .eq('tenant_id', tenant.id)
      .gte('drawer_date', startDate)
      .lte('drawer_date', endDate);

    if (error) {
      toast({ title: 'Error restoring entries', description: getErrorMessage(error), variant: 'destructive' });
    } else {
      toast({ title: `Restored all ${year} entries` });
      loadEntries();
      queryClient.invalidateQueries({ queryKey: queryKeys.cashActivity });
    }
  };

  return (
    <div className="min-h-screen" style={{ backgroundColor: colors.cream }}>
      <header className="px-6 py-4">
        <div className="max-w-5xl mx-auto">
          <h2 className="text-lg font-bold" style={{ color: colors.brown }} data-testid="text-page-title">
            Cash Activity Tracker
          </h2>
          {isChildLocation && orgName && (
            <p className="text-sm" style={{ color: colors.brownLight }}>
              {displayName} • {orgName}
            </p>
          )}
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 md:px-6">
        <ModuleIntroNudge
          moduleId="cash-deposit"
          icon={<DollarSign className="w-5 h-5" />}
          message="Log daily cash drawer counts here. We'll track discrepancies and trends so you can spot issues early. Start by setting your starting drawer amount."
        />
      </div>

      <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-4">
        {/* Date Range Section */}
        <Card style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}>
          <CardContent className="py-3 px-4">
            <div className="flex flex-wrap items-center justify-center gap-3">
              <span style={{ color: colors.brown }} className="font-medium">
                Date Range:
              </span>
              <select
                aria-label="Report period"
                value={reportPeriod}
                onChange={(event) => {
                  const period = event.target.value as ReportPeriod;
                  setReportPeriod(period);
                  if (period !== 'custom') setDateRange(reportRange(period, today));
                }}
                className="rounded-md border px-3 py-2 text-sm"
                style={{ backgroundColor: colors.creamDark, color: colors.brown }}
              >
                <option value="this-week">This week</option>
                <option value="last-week">Last week</option>
                <option value="last-7">Last 7 days</option>
                <option value="this-month">This month</option>
                <option value="last-month">Last month</option>
                <option value="last-30">Last 30 days</option>
                <option value="this-quarter">This quarter</option>
                <option value="last-quarter">Last quarter</option>
                <option value="q1">Q1</option>
                <option value="q2">Q2</option>
                <option value="q3">Q3</option>
                <option value="q4">Q4</option>
                <option value="year">Full year</option>
                <option value="custom">Custom</option>
              </select>
              <DatePickerField
                value={dateRange.start}
                onChange={(value) => {
                  setReportPeriod('custom');
                  setDateRange((prev) => ({ ...prev, start: value }));
                }}
                className="px-4 py-2 rounded-md text-sm font-medium cursor-pointer"
                style={{ backgroundColor: colors.creamDark, color: colors.brown }}
                data-testid="input-date-start"
              >
                {formatDateDisplay(dateRange.start)}
              </DatePickerField>
              <span style={{ color: colors.brown }}>to</span>
              <DatePickerField
                value={dateRange.end}
                onChange={(value) => {
                  setReportPeriod('custom');
                  setDateRange((prev) => ({ ...prev, end: value }));
                }}
                className="px-4 py-2 rounded-md text-sm font-medium cursor-pointer"
                style={{ backgroundColor: colors.creamDark, color: colors.brown }}
                data-testid="input-date-end"
              >
                {formatDateDisplay(dateRange.end)}
              </DatePickerField>
              <label className="relative cursor-pointer" data-testid="button-import">
                <Button asChild className="text-white font-medium" style={{ backgroundColor: colors.gold }}>
                  <span>Import</span>
                </Button>
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls,.ods"
                  onChange={handleImportFile}
                  className="absolute inset-0 opacity-0 cursor-pointer"
                  data-testid="input-import-file"
                />
              </label>
              <Button
                onClick={exportToCSV}
                disabled={entries.length === 0}
                className="text-white font-medium"
                style={{ backgroundColor: colors.gold }}
                data-testid="button-export-csv"
              >
                Export CSV
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Archive Section */}
        <Card style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}>
          <CardContent className="py-3 px-4">
            <div className="flex flex-wrap items-center justify-center gap-3">
              <span style={{ color: colors.brown }} className="font-medium">
                Archive:
              </span>
              {archiveYears.map((year) => (
                <Button
                  key={year}
                  size="sm"
                  onClick={() => handleArchiveYear(year)}
                  className="text-white font-medium"
                  style={{ backgroundColor: colors.brownLight }}
                  data-testid={`button-archive-${year}`}
                >
                  Archive {year}
                </Button>
              ))}
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleRestoreYear(currentYear - 1)}
                style={{ borderColor: colors.brownLight, color: colors.brown }}
                data-testid={`button-restore-${currentYear - 1}`}
              >
                {currentYear - 1} (Archived) - Restore
              </Button>
              <label className="flex items-center gap-2 cursor-pointer ml-2">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                  className="rounded"
                  data-testid="checkbox-show-archived"
                />
                <span className="text-sm" style={{ color: colors.brown }}>
                  Show Archived
                </span>
              </label>
            </div>
          </CardContent>
        </Card>

        {/* Daily Entry Form */}
        <DepositForm
          formData={formData}
          editingEntry={editingEntry}
          saving={saving}
          showAdjustments={showAdjustments}
          ownerTipsEnabled={ownerTipsEnabled}
          ownerTipsLoaded={ownerTipsLoaded}
          drawerDefault={drawerDefault}
          calculatedDeposit={calculatedDeposit()}
          diff={diff}
          netCash={netCash()}
          onUpdateField={updateField}
          onSubmit={handleSubmit}
          onResetForm={resetForm}
          onToggleAdjustments={() => setShowAdjustments(!showAdjustments)}
          onToggleOwnerTips={toggleOwnerTips}
        />

        {/* Summary Cards */}
        <DepositSummary
          daysRecorded={entries.length}
          totalGross={totalGross}
          avgDailyRevenue={avgDailyRevenue}
          excludedCount={excludedCount}
          totalDeposits={totalDeposits}
          totalVariance={totalVariance}
          comparisonGross={comparisonStats?.gross}
          comparisonAverage={comparisonStats?.average}
          comparisonDays={comparisonStats?.days}
          comparisonLabel={
            comparisonMode === 'previous'
              ? 'Prior period'
              : comparisonMode === 'custom'
                ? 'Comparison period'
                : comparisonMode === 'none'
                  ? 'Comparison'
                  : `${comparisonMode.toUpperCase()} ${dateRange.start.slice(0, 4)}`
          }
          forecastGross={forecastGross}
          recentPace={recentPace}
          reportLabel={`${formatDateDisplay(dateRange.start)} – ${formatDateDisplay(dateRange.end > today ? today : dateRange.end)}`}
          comparisonOpen={showPeriodControls}
          onTunePeriods={() => setShowPeriodControls((visible) => !visible)}
          controls={
            showPeriodControls ? (
              <Card
                id="cash-report-period-controls"
                style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}
              >
                <CardContent className="py-4 space-y-3">
                  <div className="font-medium" style={{ color: colors.brown }}>
                    Reporting periods
                  </div>
                  <div className="flex flex-wrap gap-3 items-end">
                    <label className="text-sm">
                      Reporting period
                      <select
                        value={reportPeriod}
                        onChange={(event) => {
                          const period = event.target.value as ReportPeriod;
                          setReportPeriod(period);
                          if (period !== 'custom') setDateRange(reportRange(period, today));
                        }}
                        className="block w-full border rounded-md px-3 py-2 mt-1 focus:outline-none focus:ring-2"
                        style={{ backgroundColor: colors.inputBg, borderColor: colors.creamDark, color: colors.brown }}
                      >
                        <option value="year">Full year</option>
                        <option value="this-week">This week</option>
                        <option value="last-week">Last week</option>
                        <option value="last-7">Last 7 days</option>
                        <option value="this-month">This month</option>
                        <option value="last-month">Last month</option>
                        <option value="last-30">Last 30 days</option>
                        <option value="this-quarter">This quarter</option>
                        <option value="last-quarter">Last quarter</option>
                        <option value="q1">Q1</option>
                        <option value="q2">Q2</option>
                        <option value="q3">Q3</option>
                        <option value="q4">Q4</option>
                        <option value="custom">Custom dates</option>
                      </select>
                    </label>
                    <label className="text-sm">
                      Comparison period
                      <select
                        value={comparisonMode}
                        onChange={(event) => setComparisonMode(event.target.value as typeof comparisonMode)}
                        className="block w-full border rounded-md px-3 py-2 mt-1 focus:outline-none focus:ring-2"
                        style={{ backgroundColor: colors.inputBg, borderColor: colors.creamDark, color: colors.brown }}
                      >
                        <option value="previous">Prior equal-length period</option>
                        <option value="q1">Q1</option>
                        <option value="q2">Q2</option>
                        <option value="q3">Q3</option>
                        <option value="q4">Q4</option>
                        <option value="custom">Custom dates</option>
                        <option value="none">No comparison</option>
                      </select>
                    </label>
                  </div>
                  {reportPeriod === 'custom' && (
                    <div className="flex flex-wrap gap-3 text-sm">
                      <label>
                        From{' '}
                        <input
                          type="date"
                          value={dateRange.start}
                          onChange={(e) => setDateRange((range) => ({ ...range, start: e.target.value }))}
                          className="block border rounded px-2 py-1"
                        />
                      </label>
                      <label>
                        To{' '}
                        <input
                          type="date"
                          value={dateRange.end}
                          onChange={(e) => setDateRange((range) => ({ ...range, end: e.target.value }))}
                          className="block border rounded px-2 py-1"
                        />
                      </label>
                    </div>
                  )}
                  {comparisonMode === 'custom' && (
                    <div className="flex flex-wrap gap-3 text-sm">
                      <label>
                        Compare from{' '}
                        <input
                          type="date"
                          value={customComparison.start}
                          onChange={(e) => setCustomComparison((range) => ({ ...range, start: e.target.value }))}
                          className="block border rounded px-2 py-1"
                        />
                      </label>
                      <label>
                        Compare to{' '}
                        <input
                          type="date"
                          value={customComparison.end}
                          onChange={(e) => setCustomComparison((range) => ({ ...range, end: e.target.value }))}
                          className="block border rounded px-2 py-1"
                        />
                      </label>
                    </div>
                  )}
                </CardContent>
              </Card>
            ) : null
          }
        />
        {dateRange.start > dateRange.end && (
          <p className="text-sm text-red-600">Start date must be on or before end date.</p>
        )}

        {/* Growth Tracker */}
        <GrowthTracker expanded={showGrowthTracker} onToggle={() => setShowGrowthTracker(!showGrowthTracker)} />

        {/* Transaction History */}
        <DepositHistory
          entries={entries}
          onEdit={setEditingEntry}
          onDelete={handleDelete}
          onToggleFlag={handleToggleFlag}
          onToggleExcluded={handleToggleExcluded}
          onExportPdf={handleExportPdf}
        />
      </div>
      {ConfirmDialog}
    </div>
  );
}
