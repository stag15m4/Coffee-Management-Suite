import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Clock, Download, Pencil, Plus, Trash2 } from 'lucide-react';
import { TipEmployee, Colors, isEmployeeTipEligible } from './types';
import { formatCurrency, formatHoursMinutes } from './utils';

interface EmployeeHoursEntryProps {
  colors: Colors;
  employees: TipEmployee[];
  employeeHours: Record<string, number>;
  employeePtoHours: Record<string, number>;
  ptoHoursInput: string;
  onPtoHoursInputChange: (value: string) => void;
  hourlyRate: number;
  selectedEmployee: string;
  onSelectedEmployeeChange: (name: string) => void;
  hoursInput: string;
  minutesInput: string;
  onHoursInputChange: (value: string) => void;
  onMinutesInputChange: (value: string) => void;
  onAddHours: () => void;
  savingHours: boolean;
  onEditEmployee: (name: string, hours: number) => void;
  onDeleteEmployee: (name: string) => void;
  canDelete?: boolean;
  onAddNewEmployee: () => void;
  onImportFromTimeclock: () => void;
}

const ADD_NEW_VALUE = '__add_new__';

export function EmployeeHoursEntry({
  colors,
  employees,
  employeeHours,
  employeePtoHours,
  ptoHoursInput,
  onPtoHoursInputChange,
  hourlyRate,
  selectedEmployee,
  onSelectedEmployeeChange,
  hoursInput,
  minutesInput,
  onHoursInputChange,
  onMinutesInputChange,
  onAddHours,
  savingHours,
  onEditEmployee,
  onDeleteEmployee,
  canDelete = true,
  onAddNewEmployee,
  onImportFromTimeclock,
}: EmployeeHoursEntryProps) {
  const availableEmployees = employees.filter((e) => !(e.name in employeeHours) || e.name === selectedEmployee);
  // Hours are logged for ALL hourly staff; only tip-eligible employees get a payout
  const eligibleByName = new Map(employees.map((e) => [e.name, isEmployeeTipEligible(e)]));

  const handleSelectChange = (value: string) => {
    if (value === ADD_NEW_VALUE) {
      onAddNewEmployee();
      return;
    }
    onSelectedEmployeeChange(value);
  };

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2" style={{ color: colors.brown }}>
          <Clock className="w-5 h-5" />
          <h3 className="font-semibold text-lg">Employee Hours</h3>
        </div>
        <Button
          onClick={onImportFromTimeclock}
          variant="outline"
          size="sm"
          style={{ borderColor: colors.gold, color: colors.brown }}
        >
          <Download className="w-4 h-4 mr-1.5" />
          Import from Timeclock
        </Button>
      </div>

      <p className="text-sm mb-3" style={{ color: colors.brownLight }}>
        Enter hours actually worked, excluding PTO. Record PTO separately; it earns no tips. For 32 worked hours plus 8
        PTO hours, enter 32 under Worked and 8 under PTO. Imports use worked shifts only. PTO here is a reference, not a
        payroll payment or leave balance.
      </p>
      <Table>
        <TableCaption className="sr-only">Employee hours for the week</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Employee</TableHead>
            <TableHead>Worked</TableHead>
            <TableHead>PTO (no tips)</TableHead>
            <TableHead className="text-right">Payout</TableHead>
            <TableHead className="w-16" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {Object.entries(employeeHours)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, hours]) => (
              <TableRow key={name} className="border-b" style={{ borderColor: colors.creamDark }}>
                <TableCell style={{ color: colors.brown }}>{name}</TableCell>
                <TableCell style={{ color: colors.brown }}>{formatHoursMinutes(hours)}</TableCell>
                <TableCell style={{ color: colors.brownLight }}>
                  {formatHoursMinutes(employeePtoHours[name] || 0)}
                </TableCell>
                <TableCell className="text-right font-medium" style={{ color: colors.brown }}>
                  {eligibleByName.get(name) === false ? (
                    <span className="text-xs" style={{ color: colors.brownLight }}>
                      no tips
                    </span>
                  ) : (
                    formatCurrency(hours * hourlyRate)
                  )}
                </TableCell>
                <TableCell className="text-right p-1">
                  <div className="flex justify-end gap-1">
                    <button
                      tabIndex={-1}
                      onClick={() => onEditEmployee(name, hours)}
                      className="p-1 rounded hover:bg-black/5"
                      aria-label={`Edit hours for ${name}`}
                    >
                      <Pencil className="w-3.5 h-3.5" style={{ color: colors.brownLight }} />
                    </button>
                    {canDelete && <button
                      tabIndex={-1}
                      onClick={() => onDeleteEmployee(name)}
                      className="p-1 rounded hover:bg-red-50"
                      aria-label={`Delete hours for ${name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" style={{ color: colors.red }} />
                    </button>}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          <TableRow className="border-b" style={{ borderColor: colors.creamDark }}>
            <TableCell style={{ color: colors.brown }}>
              <Label htmlFor="employee-select" className="sr-only">
                Select Employee
              </Label>
              <Select value={selectedEmployee} onValueChange={handleSelectChange}>
                <SelectTrigger
                  id="employee-select"
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  data-testid="select-employee"
                >
                  <SelectValue placeholder="Select Employee" />
                </SelectTrigger>
                <SelectContent>
                  {availableEmployees.map((emp) => (
                    <SelectItem key={emp.id} value={emp.name} data-testid={`option-employee-${emp.id}`}>
                      {emp.name}
                    </SelectItem>
                  ))}
                  <SelectSeparator />
                  <SelectItem value={ADD_NEW_VALUE}>
                    <span className="flex items-center gap-1">
                      <Plus className="w-3.5 h-3.5" />
                      Add Employee
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </TableCell>
            <TableCell>
              <div className="flex items-center gap-1">
                <Input
                  id="hours-input"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Hrs"
                  // "decimal" (not "numeric") so the on-screen keyboard offers a
                  // decimal point — a value like 35.25 is now honored, not truncated.
                  inputMode="decimal"
                  value={hoursInput}
                  onChange={(e) => onHoursInputChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onAddHours();
                    }
                  }}
                  className="w-16"
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  aria-label="Worked hours (excluding PTO)"
                  data-testid="input-hours"
                />
                <Input
                  id="minutes-input"
                  type="number"
                  min="0"
                  max="59"
                  placeholder="Min"
                  inputMode="numeric"
                  value={minutesInput}
                  onChange={(e) => onMinutesInputChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onAddHours();
                    }
                  }}
                  className="w-16"
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  aria-label="Minutes (0-59)"
                  data-testid="input-minutes"
                />
              </div>
            </TableCell>
            <TableCell>
              <Input
                type="number"
                min="0"
                max="168"
                step="0.01"
                inputMode="decimal"
                placeholder="0"
                value={ptoHoursInput}
                onChange={(e) => onPtoHoursInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onAddHours();
                  }
                }}
                className="w-20"
                aria-label="PTO hours (excluded from tips)"
                data-testid="input-pto-hours"
              />
            </TableCell>
            <TableCell className="text-right">
              <Button
                onClick={onAddHours}
                disabled={savingHours || !selectedEmployee}
                size="sm"
                style={{ backgroundColor: colors.gold, color: colors.white }}
                data-testid="button-add-hours"
              >
                Save
              </Button>
            </TableCell>
            <TableCell />
          </TableRow>
        </TableBody>
      </Table>
    </section>
  );
}
