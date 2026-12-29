import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase-queries';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/utils';

export interface StaffTask {
  id: string;
  title: string;
  description: string | null;
  assigned_to: string;
  assignee_name: string | null;
  status: string;
  due_date: string | null;
}

async function callRpc<T>(name: string, args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data as T;
}

export function useStaffTasks(enabled = true) {
  const { tenant, profile, hasRole, hasPermission, canAccessModule } = useAuth();
  const canAssign = hasRole('lead') && !hasRole('manager') && hasPermission('manage_tasks');
  return useQuery({
    queryKey: ['staff-tasks', tenant?.id, profile?.id, canAssign],
    queryFn: () => callRpc<StaffTask[]>('staff_tasks', { t: tenant?.id }),
    enabled: enabled && !!tenant?.id && !!profile?.id && canAccessModule('admin-tasks') && !hasRole('manager'),
    staleTime: 15_000,
  });
}

export function StaffTasks() {
  const { tenant, hasRole, hasPermission } = useAuth();
  const canAssign = hasRole('lead') && hasPermission('manage_tasks');
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const tasks = useStaffTasks();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState('');
  const [due, setDue] = useState('');
  const team = useQuery({
    queryKey: ['staff-task-assignees', tenant?.id],
    enabled: !!tenant?.id && canAssign,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('user_profiles')
        .select('id,full_name')
        .eq('tenant_id', tenant!.id)
        .eq('is_active', true)
        .order('full_name');
      if (error) throw error;
      return data;
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['staff-tasks'] });
  const assign = useMutation({
    mutationFn: () =>
      callRpc<string>('staff_assign_task', {
        t: tenant?.id,
        task_title: title,
        task_description: description,
        assignee,
        due: due || null,
      }),
    onSuccess: () => {
      setTitle('');
      setDescription('');
      setAssignee('');
      setDue('');
      void refresh();
      toast({ title: 'Task assigned' });
    },
    onError: (error) =>
      toast({ title: 'Could not assign task', description: getErrorMessage(error), variant: 'destructive' }),
  });
  const complete = useMutation({
    mutationFn: (id: string) => callRpc<void>('staff_complete_task', { t: tenant?.id, task_id: id }),
    onSuccess: () => {
      void refresh();
      toast({ title: 'Task completed' });
    },
    onError: (error) =>
      toast({ title: 'Could not complete task', description: getErrorMessage(error), variant: 'destructive' }),
  });

  return (
    <main className="mx-auto max-w-3xl p-4 space-y-4">
      <h1 className="text-xl font-bold">{canAssign ? 'Team Tasks' : 'My Tasks'}</h1>
      {canAssign && (
        <Card>
          <CardHeader>
            <CardTitle>Assign task</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                assign.mutate();
              }}
            >
              <div>
                <Label htmlFor="task-title">Task</Label>
                <Input
                  id="task-title"
                  required
                  maxLength={200}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="task-description">Instructions</Label>
                <Textarea
                  id="task-description"
                  maxLength={2000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="task-assignee">Assignee</Label>
                  <select
                    id="task-assignee"
                    required
                    value={assignee}
                    onChange={(e) => setAssignee(e.target.value)}
                    className="w-full h-10 rounded-md border bg-background p-2"
                  >
                    <option value="">Select employee</option>
                    {team.data?.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name || 'Employee'}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label htmlFor="task-due">Due date</Label>
                  <Input id="task-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
                </div>
              </div>
              {team.isError && (
                <p role="alert" className="text-sm text-destructive">
                  Unable to load employees.
                </p>
              )}
              <Button type="submit" disabled={assign.isPending || !title.trim() || !assignee}>
                Assign task
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Assignments</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {tasks.isError ? (
            <p role="alert">Unable to load tasks.</p>
          ) : tasks.isLoading ? (
            <p>Loading tasks…</p>
          ) : !tasks.data?.length ? (
            <p>No assigned tasks.</p>
          ) : (
            tasks.data.map((task) => (
              <div key={task.id} className="flex items-start justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="font-medium break-words">{task.title}</p>
                  {task.description && (
                    <p className="text-sm text-muted-foreground whitespace-pre-wrap">{task.description}</p>
                  )}
                  <p className="text-xs text-muted-foreground mt-1">
                    {canAssign && task.assignee_name ? task.assignee_name + ' · ' : ''}
                    {task.due_date || 'No due date'} · {task.status.replace('_', ' ')}
                  </p>
                </div>
                {task.status !== 'completed' && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={complete.isPending}
                    onClick={() => complete.mutate(task.id)}
                  >
                    Complete
                  </Button>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </main>
  );
}

type Attendance = { employee_name: string; clock_in: string; clock_out: string | null; worked_minutes: number };
type Leave = { employee_name: string; start_date: string; end_date: string; status: string };
export function SupervisorAttendance() {
  const { tenant, profile } = useAuth();
  const rows = useQuery({
    queryKey: ['supervisor-attendance', tenant?.id, profile?.id],
    queryFn: () => callRpc<Attendance[]>('supervisor_attendance', { t: tenant?.id }),
    enabled: !!tenant?.id,
    refetchInterval: 60_000,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Team attendance</CardTitle>
        <p className="text-sm text-muted-foreground">Active and recent clock sessions (last 48 hours)</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.isError ? (
          <p role="alert">Team attendance unavailable.</p>
        ) : rows.isLoading ? (
          <p>Loading attendance…</p>
        ) : !rows.data?.length ? (
          <p>No recent sessions.</p>
        ) : (
          rows.data.map((row, i) => (
            <div key={i} className="flex justify-between gap-3 border-b py-2 text-sm">
              <div>
                <p className="font-medium">{row.employee_name}</p>
                <p className="text-xs text-muted-foreground">
                  {new Date(row.clock_in).toLocaleString()} –{' '}
                  {row.clock_out ? new Date(row.clock_out).toLocaleString() : 'On duty'}
                </p>
              </div>
              <div className="shrink-0 text-right">
                {Number(row.worked_minutes) / 60 < 1
                  ? row.worked_minutes + ' min'
                  : (Number(row.worked_minutes) / 60).toFixed(1) + ' hr'}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
export function SupervisorTimeOff() {
  const { tenant, profile } = useAuth();
  const rows = useQuery({
    queryKey: ['supervisor-time-off', tenant?.id, profile?.id],
    queryFn: () => callRpc<Leave[]>('supervisor_time_off', { t: tenant?.id }),
    enabled: !!tenant?.id,
    staleTime: 30_000,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Upcoming team leave</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.isError ? (
          <p role="alert">Team leave unavailable.</p>
        ) : rows.isLoading ? (
          <p>Loading requests…</p>
        ) : !rows.data?.length ? (
          <p>No upcoming leave requests.</p>
        ) : (
          rows.data.map((row, i) => (
            <div key={i} className="flex justify-between gap-3 border-b py-2 text-sm">
              <div>
                <p className="font-medium">{row.employee_name}</p>
                <p className="text-xs text-muted-foreground">
                  {row.start_date} – {row.end_date}
                </p>
              </div>
              <span className="capitalize">{row.status}</span>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

const amounts = [
  ['gross_revenue', 'Gross Revenue'],
  ['starting_drawer', 'Starting Drawer'],
  ['cash_sales', 'Cash Sales'],
  ['tip_pool', 'Tip Pool'],
  ['owner_tips', 'Owner Tips'],
  ['pay_in', 'Pay In'],
  ['pay_out', 'Pay Out'],
  ['cash_refund', 'Cash Refund'],
  ['actual_deposit', 'Actual Cash Deposit'],
] as const;
type AmountKey = (typeof amounts)[number][0];
export function SupervisorDeposit() {
  const { tenant } = useAuth();
  const { toast } = useToast();
  const [day, setDay] = useState(new Date().toLocaleDateString('en-CA'));
  const [values, setValues] = useState<Record<AmountKey, string>>(
    () =>
      Object.fromEntries(
        amounts.map(([key]) => [
          key,
          key === 'starting_drawer' ? Number(tenant?.starting_drawer_default ?? 200).toFixed(2) : '',
        ])
      ) as Record<AmountKey, string>
  );
  const [transactions, setTransactions] = useState('');
  const [notes, setNotes] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const submit = useMutation({
    mutationFn: () =>
      callRpc<string>('supervisor_submit_deposit', {
        t: tenant?.id,
        entry: {
          drawer_date: day,
          ...Object.fromEntries(amounts.map(([key]) => [key, Number(values[key] || 0)])),
          transaction_count: transactions === '' ? null : Number(transactions),
          notes,
        },
      }),
    onSuccess: (id) => {
      setReceipt(id);
      toast({ title: 'Daily deposit recorded' });
    },
    onError: (error) =>
      toast({ title: 'Deposit not saved', description: getErrorMessage(error), variant: 'destructive' }),
  });
  return (
    <main className="mx-auto max-w-3xl p-4 space-y-4">
      <h1 className="text-xl font-bold">Cash Deposits</h1>
      <Card>
        <CardHeader>
          <CardTitle>Daily deposit</CardTitle>
          <p className="text-sm text-muted-foreground">
            Submit the closing figures. A manager must handle corrections to saved entries.
          </p>
        </CardHeader>
        <CardContent>
          {receipt ? (
            <div role="status" className="space-y-3">
              <p className="font-medium">Deposit recorded for {day}.</p>
              <Button
                variant="outline"
                onClick={() => {
                  setReceipt(null);
                  setValues(
                    Object.fromEntries(
                      amounts.map(([key]) => [
                        key,
                        key === 'starting_drawer' ? Number(tenant?.starting_drawer_default ?? 200).toFixed(2) : '',
                      ])
                    ) as Record<AmountKey, string>
                  );
                  setTransactions('');
                  setNotes('');
                }}
              >
                Record another deposit
              </Button>
            </div>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                submit.mutate();
              }}
            >
              <div>
                <Label htmlFor="deposit-day">Business date</Label>
                <Input required type="date" id="deposit-day" value={day} onChange={(e) => setDay(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                {amounts.map(([key, label]) => (
                  <div key={key}>
                    <Label htmlFor={key}>{label} ($)</Label>
                    <Input
                      required={['gross_revenue', 'starting_drawer', 'cash_sales', 'actual_deposit'].includes(key)}
                      id={key}
                      type="number"
                      step="0.01"
                      min="0"
                      max="99999999.99"
                      placeholder="0.00"
                      value={values[key]}
                      onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                    />
                  </div>
                ))}
              </div>
              <div>
                <Label htmlFor="transactions">Transactions (optional)</Label>
                <Input
                  id="transactions"
                  type="number"
                  min="0"
                  max="1000000"
                  step="1"
                  value={transactions}
                  onChange={(e) => setTransactions(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="deposit-notes">Notes</Label>
                <Textarea
                  id="deposit-notes"
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={submit.isPending}>
                Submit daily deposit
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
