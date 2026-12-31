import { useEffect, useState } from 'react';
import { getErrorMessage } from '@/lib/utils';
import { supabase } from '@/lib/supabase-queries';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ChevronDown, ChevronUp, Pencil, Printer, Trash2 } from 'lucide-react';
import { CC_FEE_RATE, SpecialEvent, SpecialEventApproval, TipEmployee } from './types';
import { formatCurrency, formatHoursMinutes, parseHoursAndMinutes } from './utils';
import { buildSpecialEventPdfHtml } from './export-helpers';
import type { Colors } from './types';

interface SpecialEventCardProps {
  colors: Colors;
  tenantId: string;
  companyName: string;
  event: SpecialEvent;
  allEmployees: TipEmployee[];
  onChanged: () => void;
  onDelete: () => void;
  canDelete?: boolean;
}

export function SpecialEventCard({
  colors,
  tenantId,
  companyName,
  event,
  allEmployees,
  onChanged,
  onDelete,
  canDelete = true,
}: SpecialEventCardProps) {
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const [cashTips, setCashTips] = useState(String(event.cash_tips || ''));
  const [ccTips, setCcTips] = useState(String(event.cc_tips || ''));
  const [savingTips, setSavingTips] = useState(false);

  const [hours, setHours] = useState<Record<string, number>>({});
  const [selectedEmployee, setSelectedEmployee] = useState('');
  const [hoursInput, setHoursInput] = useState('');
  const [minutesInput, setMinutesInput] = useState('');
  const [savingHours, setSavingHours] = useState(false);

  const [approval, setApproval] = useState<SpecialEventApproval | null>(null);
  const [approving, setApproving] = useState(false);
  const [sendingStatements, setSendingStatements] = useState(false);

  // Not filtered by is_active/tip_eligible: the server deliberately allows
  // an inactive employee to be paid for an event they worked (e.g. they
  // picked up a one-off shift, or were deactivated after the fact) -- see
  // server/routes/specialEvents.ts and tests/unit/special-event-hours-sql.test.ts.
  const employeeNameById = new Map(allEmployees.map((e) => [e.id, e.name]));

  const loadDetail = async () => {
    const [{ data: hoursRows, error: hoursError }, { data: approvalRow, error: approvalError }] = await Promise.all([
      supabase.from('special_event_hours').select('employee_id, hours').eq('event_id', event.id),
      supabase
        .from('special_event_payout_approvals')
        .select('event_id, status, total_pool, employee_payouts')
        .eq('event_id', event.id)
        .maybeSingle(),
    ]);
    if (hoursError) {
      toast({ title: 'Error loading event hours', description: getErrorMessage(hoursError), variant: 'destructive' });
      return;
    }
    const map: Record<string, number> = {};
    (hoursRows || []).forEach((r: any) => {
      map[r.employee_id] = parseFloat(r.hours) || 0;
    });
    setHours(map);
    // A manager-only read -- a lead role gets no row back (not an error), so
    // this stays null and the Approve button simply isn't shown to them.
    if (!approvalError) setApproval((approvalRow as SpecialEventApproval) || null);
  };

  useEffect(() => {
    if (expanded) loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, event.id]);

  const cashTotal = parseFloat(cashTips) || 0;
  const ccTotal = parseFloat(ccTips) || 0;
  const ccAfterFee = ccTotal * (1 - CC_FEE_RATE);
  const totalPool = cashTotal + ccAfterFee;
  const totalHours = Object.values(hours).reduce((a, b) => a + b, 0);
  const hourlyRate = totalHours > 0 ? totalPool / totalHours : 0;
  const isApproved = approval?.status === 'approved';
  // Once approved, show the server's canonical snapshot rather than
  // recomputing locally -- the server assigns a rounding remainder to one
  // employee so payouts sum exactly to the pool, which this simple
  // hours * hourlyRate multiplication doesn't reproduce. Falls back to the
  // live estimate for a lead role, who can log hours but can't read the
  // approvals table (RLS requires manager+, same as the weekly flow).
  // Gated on isApproved, not just the presence of a snapshot: an edit after
  // approval flips status to 'rejected' (invalidate_special_event_approval)
  // but leaves employee_payouts in place as history, so an ungated lookup
  // would keep showing stale pre-edit amounts under a "Not approved" badge.
  const approvedPayoutById = new Map(
    isApproved ? (approval?.employee_payouts || []).map((p) => [p.employee_id, p.payout]) : []
  );

  const saveTips = async () => {
    setSavingTips(true);
    try {
      const { error } = await supabase
        .from('special_events')
        .update({ cash_tips: cashTotal, cc_tips: ccTotal, updated_at: new Date().toISOString() })
        .eq('id', event.id)
        .eq('tenant_id', tenantId);
      if (error) throw error;
      toast({ title: 'Event tips saved' });
      setApproval(null);
      onChanged();
    } catch (error: unknown) {
      toast({ title: 'Error saving tips', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSavingTips(false);
    }
  };

  const addHours = async () => {
    if (!selectedEmployee) {
      toast({ title: 'Please select an employee', variant: 'destructive' });
      return;
    }
    const totalHrs = parseHoursAndMinutes(hoursInput, minutesInput);
    if (totalHrs === null) {
      toast({ title: 'Please enter a valid number of hours', variant: 'destructive' });
      return;
    }
    setSavingHours(true);
    try {
      const { error } = await supabase
        .from('special_event_hours')
        .upsert(
          { tenant_id: tenantId, event_id: event.id, employee_id: selectedEmployee, hours: totalHrs },
          { onConflict: 'event_id,employee_id' }
        );
      if (error) throw error;
      toast({ title: `${employeeNameById.get(selectedEmployee)}: ${formatHoursMinutes(totalHrs)} saved` });
      setSelectedEmployee('');
      setHoursInput('');
      setMinutesInput('');
      setApproval(null);
      loadDetail();
    } catch (error: unknown) {
      toast({ title: 'Error saving hours', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSavingHours(false);
    }
  };

  const editHours = (employeeId: string, hrs: number) => {
    setSelectedEmployee(employeeId);
    const h = Math.floor(hrs);
    const m = Math.round((hrs - h) * 60);
    setHoursInput(h.toString());
    setMinutesInput(m.toString());
  };

  const deleteHours = async (employeeId: string) => {
    if (!canDelete) return;
    try {
      const { error } = await supabase
        .from('special_event_hours')
        .delete()
        .eq('event_id', event.id)
        .eq('employee_id', employeeId);
      if (error) throw error;
      setApproval(null);
      loadDetail();
    } catch (error: unknown) {
      toast({ title: 'Error removing hours', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  const approveEvent = async () => {
    setApproving(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Please sign in again');
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` };
      const request = async (action: 'calculate' | 'approve', body: object) => {
        const response = await fetch(`/api/special-events/${action}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Approval failed');
        return result;
      };
      const calculation = await request('calculate', { tenantId, eventId: event.id });
      if (Math.abs(calculation.cashTips - cashTotal) > 0.005 || Math.abs(calculation.ccTips - ccTotal) > 0.005) {
        throw new Error('Save tips before approving.');
      }
      await request('approve', {
        tenantId,
        eventId: event.id,
        cashTips: calculation.cashTips,
        ccTips: calculation.ccTips,
        totalPool: calculation.totalPool,
        totalHours: calculation.totalHours,
        hourlyRate: calculation.hourlyRate,
        employees: calculation.employees,
      });
      toast({ title: 'Event payout approved' });
      loadDetail();
    } catch (error: unknown) {
      toast({ title: 'Approval failed', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setApproving(false);
    }
  };

  const sendStatements = async () => {
    setSendingStatements(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error('Please sign in again');
      const response = await fetch('/api/special-events/send-statements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ tenantId, eventId: event.id, companyName }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to send statements');
      const skippedNote = result.skipped?.length > 0 ? ` ${result.skipped.length} skipped (no email on file).` : '';
      toast({
        title: `Sent ${result.sent} statement${result.sent === 1 ? '' : 's'}`,
        description: skippedNote || undefined,
      });
    } catch (error: unknown) {
      toast({ title: 'Failed to send statements', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSendingStatements(false);
    }
  };

  const printEvent = () => {
    const employeePayouts = Object.entries(hours)
      .map(([employeeId, hrs]) => ({
        employee_name: employeeNameById.get(employeeId) || 'Unknown',
        hours: hrs,
        payout: approvedPayoutById.get(employeeId) ?? hrs * hourlyRate,
      }))
      .sort((a, b) => a.employee_name.localeCompare(b.employee_name));
    const eventDateLabel = new Date(`${event.event_date}T00:00:00`).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const html = buildSpecialEventPdfHtml({
      companyName,
      eventName: event.name,
      eventDateLabel,
      cashTotal,
      ccTotal,
      ccAfterFee,
      totalPool,
      totalHours,
      hourlyRate,
      employeePayouts,
      approved: isApproved,
    });
    const printWindow = window.open('', '_blank');
    if (printWindow) {
      printWindow.document.write(html);
      printWindow.document.close();
    }
  };

  const availableEmployees = allEmployees.filter((e) => !(e.id in hours) || e.id === selectedEmployee);

  return (
    <Card style={{ backgroundColor: colors.white, borderColor: colors.creamDark }}>
      <CardContent className="p-4">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-2 text-left flex-1"
          >
            {expanded ? (
              <ChevronUp className="w-4 h-4 shrink-0" style={{ color: colors.brownLight }} />
            ) : (
              <ChevronDown className="w-4 h-4 shrink-0" style={{ color: colors.brownLight }} />
            )}
            <div>
              <p className="font-semibold" style={{ color: colors.brown }}>
                {event.name}
              </p>
              <p className="text-xs" style={{ color: colors.brownLight }}>
                {new Date(`${event.event_date}T00:00:00`).toLocaleDateString('en-US', {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
                {event.start_time ? ` • ${event.start_time.slice(0, 5)}` : ''}
                {event.end_time ? ` – ${event.end_time.slice(0, 5)}` : ''}
              </p>
            </div>
          </button>
          {isApproved ? (
            <span
              className="text-xs px-2 py-0.5 rounded font-medium shrink-0"
              style={{ backgroundColor: colors.green, color: colors.white }}
            >
              Approved
            </span>
          ) : (
            <span className="text-xs px-2 py-0.5 rounded shrink-0" style={{ color: colors.brownLight }}>
              Not approved
            </span>
          )}
          {!isApproved && canDelete && (
            <button
              type="button"
              onClick={onDelete}
              aria-label={`Delete ${event.name}`}
              className="p-1 rounded hover:bg-red-50 shrink-0"
            >
              <Trash2 className="w-4 h-4" style={{ color: colors.red }} />
            </button>
          )}
        </div>

        {expanded && (
          <div className="mt-4 space-y-4 pt-4 border-t" style={{ borderColor: colors.creamDark }}>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-xs">Cash tips</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={cashTips}
                  onChange={(e) => setCashTips(e.target.value)}
                  className="w-28"
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  disabled={isApproved}
                />
              </div>
              <div>
                <Label className="text-xs">Credit card tips</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={ccTips}
                  onChange={(e) => setCcTips(e.target.value)}
                  className="w-28"
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  disabled={isApproved}
                />
              </div>
              <Button
                onClick={saveTips}
                disabled={savingTips || isApproved}
                size="sm"
                style={{ backgroundColor: colors.gold, color: colors.white }}
              >
                Save Tips
              </Button>
              <p className="text-sm ml-auto" style={{ color: colors.brown }}>
                Pool: <span className="font-semibold">{formatCurrency(totalPool)}</span>{' '}
                <span className="text-xs" style={{ color: colors.brownLight }}>
                  (CC after 3.5% fee: {formatCurrency(ccAfterFee)})
                </span>
              </p>
            </div>

            <div>
              <p className="text-sm font-medium mb-2" style={{ color: colors.brown }}>
                Who worked this event
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Hours</TableHead>
                    <TableHead className="text-right">Payout</TableHead>
                    <TableHead className="w-16" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.entries(hours)
                    .sort(([a], [b]) => (employeeNameById.get(a) || '').localeCompare(employeeNameById.get(b) || ''))
                    .map(([employeeId, hrs]) => (
                      <TableRow key={employeeId} className="border-b" style={{ borderColor: colors.creamDark }}>
                        <TableCell style={{ color: colors.brown }}>
                          {employeeNameById.get(employeeId) || 'Unknown'}
                        </TableCell>
                        <TableCell style={{ color: colors.brown }}>{formatHoursMinutes(hrs)}</TableCell>
                        <TableCell className="text-right font-medium" style={{ color: colors.brown }}>
                          {formatCurrency(approvedPayoutById.get(employeeId) ?? hrs * hourlyRate)}
                        </TableCell>
                        <TableCell className="text-right p-1">
                          {!isApproved && (
                            <div className="flex justify-end gap-1">
                              <button
                                tabIndex={-1}
                                onClick={() => editHours(employeeId, hrs)}
                                className="p-1 rounded hover:bg-black/5"
                                aria-label={`Edit hours for ${employeeNameById.get(employeeId)}`}
                              >
                                <Pencil className="w-3.5 h-3.5" style={{ color: colors.brownLight }} />
                              </button>
                              {canDelete && <button
                                tabIndex={-1}
                                onClick={() => deleteHours(employeeId)}
                                className="p-1 rounded hover:bg-red-50"
                                aria-label={`Remove ${employeeNameById.get(employeeId)}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" style={{ color: colors.red }} />
                              </button>}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  {!isApproved && (
                    <TableRow>
                      <TableCell>
                        <Select value={selectedEmployee} onValueChange={setSelectedEmployee}>
                          <SelectTrigger style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}>
                            <SelectValue placeholder="Select employee" />
                          </SelectTrigger>
                          <SelectContent>
                            {availableEmployees.map((emp) => (
                              <SelectItem key={emp.id} value={emp.id}>
                                {emp.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            inputMode="decimal"
                            placeholder="Hrs"
                            value={hoursInput}
                            onChange={(e) => setHoursInput(e.target.value)}
                            className="w-16"
                            style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                          />
                          <Input
                            type="number"
                            min="0"
                            max="59"
                            inputMode="numeric"
                            placeholder="Min"
                            value={minutesInput}
                            onChange={(e) => setMinutesInput(e.target.value)}
                            className="w-16"
                            style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                          />
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          onClick={addHours}
                          disabled={savingHours || !selectedEmployee}
                          size="sm"
                          style={{ backgroundColor: colors.gold, color: colors.white }}
                        >
                          Add
                        </Button>
                      </TableCell>
                      <TableCell />
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={approveEvent}
                disabled={approving || isApproved || totalHours <= 0 || totalPool <= 0}
                style={{ backgroundColor: colors.gold, color: colors.white }}
              >
                {approving ? 'Approving...' : isApproved ? 'Approved' : 'Approve event payout'}
              </Button>
              {isApproved && (
                <Button variant="outline" onClick={sendStatements} disabled={sendingStatements}>
                  {sendingStatements ? 'Sending...' : 'Email statements'}
                </Button>
              )}
              <Button
                variant="outline"
                onClick={printEvent}
                disabled={totalHours <= 0}
                style={{ borderColor: colors.gold, color: colors.brown }}
              >
                <Printer className="w-4 h-4 mr-1.5" />
                Print
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
