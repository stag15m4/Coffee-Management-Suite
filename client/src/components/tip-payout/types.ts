export const CC_FEE_RATE = 0.035;

export interface TipEmployee {
  id: string;
  tenant_id: string;
  name: string;
  is_active: boolean | null;
  tip_eligible: boolean | null;
  user_profile_id?: string | null;
  email?: string | null;
  termination_date?: string | null;
}

// Helper to treat null as active (true)
export const isEmployeeActive = (emp: TipEmployee) => emp.is_active !== false;

// Helper to treat null as eligible (true) — backward compat for existing records
export const isEmployeeTipEligible = (emp: TipEmployee) => emp.tip_eligible !== false;

// An employee still counts for a given (Monday-keyed) week if they're
// active, OR if their termination date falls on/after that Monday — so the
// partial week containing their last day still counts even after they've
// been deactivated. Once a termination date is set, it's authoritative
// regardless of is_active — an is_active:true row with a stale past
// termination date (e.g. reactivated without clearing the date) must still
// be excluded from later weeks, matching the server's WHERE clause exactly
// (POST /api/tip-payouts/calculate and /approve). A plain is_active-OR-covered
// check would let such a row through here while the server rejects it,
// which looks like a permanently stuck "refresh this week" approval error.
// Keep both in sync if this logic ever changes.
export const isEmployeeActiveForWeek = (emp: TipEmployee, weekKey: string): boolean =>
  emp.termination_date ? emp.termination_date >= weekKey : isEmployeeActive(emp);

export interface WeeklyTipData {
  id?: string;
  tenant_id: string;
  week_key: string;
  cash_tips: number;
  cc_tips: number;
  cash_entries: number[];
  cc_entries: number[];
}

export interface EmployeeHours {
  id?: string;
  tenant_id: string;
  employee_id: string;
  week_key: string;
  hours: number;
}

export interface PayoutCalculation {
  cashTotal: number;
  ccTotal: number;
  ccAfterFee: number;
  totalPool: number;
  totalTeamHours: number;
  hourlyRate: number;
  weekRange: { start: string; end: string };
}

export interface ImportedHours {
  tipEmployeeId: string;
  tipEmployeeName: string;
  totalHours: number;
  entryCount: number;
  matched: boolean;
}

export interface UnmatchedEntry {
  employeeName: string;
  totalHours: number;
  entryCount: number;
}

export interface ServerCalculationResult {
  weekKey: string;
  cashTips: number;
  ccTips: number;
  ccAfterFee: number;
  totalPool: number;
  totalHours: number;
  hourlyRate: number;
  distributionMethod: 'hours' | 'equal' | 'points';
  employees: Array<{
    employee_id: string;
    employee_name: string;
    hours: number;
    payout: number;
  }>;
  calculatedAt: string;
  calculatedBy: string;
}

export interface PayoutApprovalResult {
  id: string;
  status: 'approved';
  approvedAt: string;
  approvedBy: string;
  weekKey: string;
  totalPool: number;
  employeeCount: number;
}

// A one-off tip pool tied to a specific special event (e.g. a holiday
// market), split only among the employees who worked it -- see
// SpecialEvents.tsx / server/routes/specialEvents.ts.
export interface SpecialEvent {
  id: string;
  tenant_id: string;
  name: string;
  event_date: string;
  start_time: string | null;
  end_time: string | null;
  cash_tips: number;
  cc_tips: number;
}

export interface SpecialEventHoursRow {
  id?: string;
  tenant_id: string;
  event_id: string;
  employee_id: string;
  hours: number;
}

export interface SpecialEventApproval {
  event_id: string;
  status: 'pending' | 'approved' | 'rejected';
  total_pool: number;
  employee_payouts: Array<{ employee_id: string; employee_name: string; hours: number; payout: number }>;
}

export interface Colors {
  gold: string;
  goldLight: string;
  brown: string;
  brownLight: string;
  cream: string;
  creamDark: string;
  white: string;
  inputBg: string;
  green: string;
  red: string;
}
