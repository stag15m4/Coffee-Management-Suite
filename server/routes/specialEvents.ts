import type { Express, Request, Response } from 'express';
import { db } from '../db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import logger from '../logger';
import { getUserIdFromRequest, logAuditEvent } from './core';
import { sendTipPayoutStatementEmail } from '../resend';

const CC_FEE_RATE = 0.035;

const specialEventCalculateSchema = z.object({
  tenantId: z.string().uuid(),
  eventId: z.string().uuid(),
});

const specialEventApproveSchema = z.object({
  tenantId: z.string().uuid(),
  eventId: z.string().uuid(),
  cashTips: z.number().min(0),
  ccTips: z.number().min(0),
  totalPool: z.number().min(0),
  totalHours: z.number().min(0),
  hourlyRate: z.number().min(0),
  employees: z
    .array(
      z.object({
        employee_id: z.string().uuid(),
        employee_name: z.string(),
        hours: z.number().min(0),
        payout: z.number().min(0),
      })
    )
    .min(1, 'At least one employee payout is required'),
});

const specialEventSendStatementsSchema = z.object({
  tenantId: z.string().uuid(),
  eventId: z.string().uuid(),
  companyName: z.string().trim().min(1).max(200).optional(),
});

export function registerSpecialEventRoutes(app: Express): void {
  // POST /api/special-events/calculate
  // Server-side calculation for one special event's tip pool, split by hours
  // worked AT THAT EVENT. Unlike the weekly flow, candidates are NOT filtered
  // by tip_employees.is_active/tip_eligible: an hours row for this event is
  // itself the "worked it" signal, matching the shop's policy that staff who
  // don't work the event get none of its tips.
  app.post('/api/special-events/calculate', async (req: Request, res: Response) => {
    try {
      const { userId } = await getUserIdFromRequest(req);
      if (!userId) return res.status(401).json({ error: 'Authentication required' });

      const profileResult = await db.execute(
        sql`SELECT tenant_id, role FROM user_profiles WHERE id = ${userId}::uuid AND is_active = true LIMIT 1`
      );
      const profile = profileResult.rows[0] as any;
      if (!profile) return res.status(403).json({ error: 'No active profile found' });

      const body = specialEventCalculateSchema.parse(req.body);

      const location = await db.execute(sql`
        SELECT id FROM tenants WHERE id = ${body.tenantId}::uuid
          AND (id = ${profile.tenant_id}::uuid OR parent_tenant_id = ${profile.tenant_id}::uuid)
      `);
      if (!location.rows.length) {
        return res.status(403).json({ error: 'Not authorized for this tenant' });
      }

      const allowedRoles = ['lead', 'manager', 'owner'];
      if (!allowedRoles.includes(profile.role)) {
        return res.status(403).json({ error: 'Insufficient role. Requires lead, manager, or owner.' });
      }

      const eventResult = await db.execute(sql`
        SELECT id, name, cash_tips, cc_tips
        FROM special_events
        WHERE id = ${body.eventId}::uuid AND tenant_id = ${body.tenantId}::uuid
        LIMIT 1
      `);
      const event = eventResult.rows[0] as any;
      if (!event) return res.status(404).json({ error: 'Special event not found.' });

      const cashTips = parseFloat(event.cash_tips) || 0;
      const ccTips = parseFloat(event.cc_tips) || 0;
      const ccAfterFee = ccTips * (1 - CC_FEE_RATE);
      const totalPool = cashTips + ccAfterFee;

      if (totalPool <= 0) {
        return res.status(400).json({ error: 'Tip pool must be positive. Enter tip amounts first.' });
      }

      const hoursResult = await db.execute(sql`
        SELECT seh.employee_id, seh.hours, te.name AS employee_name
        FROM special_event_hours seh
        JOIN tip_employees te ON te.id = seh.employee_id
        WHERE seh.tenant_id = ${body.tenantId}::uuid AND seh.event_id = ${body.eventId}::uuid
        ORDER BY te.name
      `);
      const employeeRows = hoursResult.rows as any[];
      if (employeeRows.length === 0) {
        return res.status(400).json({ error: 'No hours logged for this event yet. Add hours first.' });
      }

      const totalHours = employeeRows.reduce((sum, r) => sum + (parseFloat(r.hours) || 0), 0);
      if (totalHours <= 0) {
        return res.status(400).json({ error: 'At least one employee needs hours greater than zero.' });
      }

      const hourlyRate = totalPool / totalHours;
      const employeePayouts = employeeRows.map((r) => {
        const hours = parseFloat(r.hours) || 0;
        return {
          employee_id: r.employee_id,
          employee_name: r.employee_name,
          hours,
          payout: Math.round(hours * hourlyRate * 100) / 100,
        };
      });

      // Adjust rounding: ensure payouts sum to totalPool exactly
      const payoutSum = employeePayouts.reduce((sum, p) => sum + p.payout, 0);
      const roundingDiff = Math.round((totalPool - payoutSum) * 100) / 100;
      if (roundingDiff !== 0) {
        employeePayouts[0].payout = Math.round((employeePayouts[0].payout + roundingDiff) * 100) / 100;
      }

      logger.info(
        {
          userId,
          tenantId: body.tenantId,
          eventId: body.eventId,
          totalPool: totalPool.toFixed(2),
          employeeCount: employeePayouts.length,
        },
        'Special event tip calculation requested'
      );

      res.json({
        eventId: body.eventId,
        eventName: event.name,
        cashTips,
        ccTips,
        ccAfterFee: Math.round(ccAfterFee * 100) / 100,
        totalPool: Math.round(totalPool * 100) / 100,
        totalHours: Math.round(totalHours * 100) / 100,
        hourlyRate: Math.round(hourlyRate * 10000) / 10000,
        employees: employeePayouts,
        calculatedAt: new Date().toISOString(),
        calculatedBy: userId,
      });
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Invalid request data', details: error.errors });
      }
      logger.error({ err: error }, 'Special event calculate error');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /api/special-events/approve
  // Stores an approved special-event payout record for audit trail. Same
  // server-side re-validation discipline as POST /api/tip-payouts/approve:
  // binds to the exact saved event tips and hours, never a client-submitted
  // allocation.
  app.post('/api/special-events/approve', async (req: Request, res: Response) => {
    try {
      const { userId } = await getUserIdFromRequest(req);
      if (!userId) return res.status(401).json({ error: 'Authentication required' });

      const profileResult = await db.execute(
        sql`SELECT tenant_id, role FROM user_profiles WHERE id = ${userId}::uuid AND is_active = true LIMIT 1`
      );
      const profile = profileResult.rows[0] as any;
      if (!profile) return res.status(403).json({ error: 'No active profile found' });

      const body = specialEventApproveSchema.parse(req.body);

      const location = await db.execute(sql`
        SELECT id FROM tenants WHERE id = ${body.tenantId}::uuid
          AND (id = ${profile.tenant_id}::uuid OR parent_tenant_id = ${profile.tenant_id}::uuid)
      `);
      if (!location.rows.length) {
        return res.status(403).json({ error: 'Not authorized for this tenant' });
      }

      if (!['manager', 'owner'].includes(profile.role)) {
        return res.status(403).json({ error: 'Only managers or owners can approve payouts.' });
      }

      const eventResult = await db.execute(sql`
        SELECT cash_tips, cc_tips FROM special_events
        WHERE id = ${body.eventId}::uuid AND tenant_id = ${body.tenantId}::uuid
        LIMIT 1
      `);
      const event = eventResult.rows[0] as any;
      if (!event) return res.status(404).json({ error: 'Special event not found.' });

      const dbCash = parseFloat(event.cash_tips) || 0;
      const dbCc = parseFloat(event.cc_tips) || 0;
      const dbPool = dbCash + dbCc * (1 - CC_FEE_RATE);

      if (
        Math.abs(dbCash - body.cashTips) > 0.005 ||
        Math.abs(dbCc - body.ccTips) > 0.005 ||
        Math.abs(dbPool - body.totalPool) > 0.005
      ) {
        return res.status(409).json({ error: 'Event tips changed. Refresh before approving.' });
      }

      const hoursResult = await db.execute(sql`
        SELECT seh.employee_id, seh.hours, te.name
        FROM special_event_hours seh
        JOIN tip_employees te ON te.id = seh.employee_id AND te.tenant_id = seh.tenant_id
        WHERE seh.tenant_id = ${body.tenantId}::uuid AND seh.event_id = ${body.eventId}::uuid
        ORDER BY te.name, te.id
      `);
      const rows = hoursResult.rows as Array<{ employee_id: string; hours: string; name: string }>;
      const hours = rows.reduce((sum, row) => sum + Number(row.hours), 0);
      if (
        !rows.length ||
        hours <= 0 ||
        body.employees.length !== rows.length ||
        Math.abs(hours - body.totalHours) > 0.005 ||
        Math.abs(dbPool / hours - body.hourlyRate) > 0.0001
      ) {
        return res.status(409).json({ error: 'Event hours changed. Refresh before approving.' });
      }
      const expected = rows.map((row) => ({
        id: row.employee_id,
        hours: Number(row.hours),
        payout: Math.round(((Number(row.hours) * dbPool) / hours) * 100) / 100,
      }));
      const difference = Math.round((dbPool - expected.reduce((sum, row) => sum + row.payout, 0)) * 100) / 100;
      expected[0].payout = Math.round((expected[0].payout + difference) * 100) / 100;
      const submitted = new Map(body.employees.map((employee) => [employee.employee_id, employee]));
      if (
        submitted.size !== expected.length ||
        expected.some((row) => {
          const employee = submitted.get(row.id);
          return (
            !employee || Math.abs(employee.hours - row.hours) > 0.005 || Math.abs(employee.payout - row.payout) > 0.005
          );
        })
      ) {
        return res.status(409).json({ error: 'Payout allocation changed. Refresh before approving.' });
      }
      const canonicalPayouts = rows.map((row) => ({
        employee_id: row.employee_id,
        employee_name: row.name,
        hours: Number(row.hours),
        payout: expected.find((item) => item.id === row.employee_id)!.payout,
      }));

      const insertResult = await db.execute(sql`
        INSERT INTO special_event_payout_approvals (
          tenant_id, event_id, cash_tips, cc_tips, cc_fee_rate,
          total_pool, total_hours, hourly_rate,
          employee_payouts, calculated_by, calculated_at,
          approved_by, approved_at, status, updated_at
        ) VALUES (
          ${body.tenantId}::uuid,
          ${body.eventId}::uuid,
          ${body.cashTips},
          ${body.ccTips},
          ${CC_FEE_RATE},
          ${body.totalPool},
          ${body.totalHours},
          ${body.hourlyRate},
          ${JSON.stringify(canonicalPayouts)}::jsonb,
          ${userId}::uuid,
          NOW(),
          ${userId}::uuid,
          NOW(),
          'approved',
          NOW()
        )
        ON CONFLICT (event_id) DO UPDATE SET
          cash_tips = EXCLUDED.cash_tips, cc_tips = EXCLUDED.cc_tips,
          total_pool = EXCLUDED.total_pool, total_hours = EXCLUDED.total_hours,
          hourly_rate = EXCLUDED.hourly_rate,
          employee_payouts = EXCLUDED.employee_payouts,
          calculated_by = EXCLUDED.calculated_by, calculated_at = NOW(),
          approved_by = EXCLUDED.approved_by, approved_at = NOW(),
          status = 'approved', updated_at = NOW()
        WHERE special_event_payout_approvals.status <> 'approved'
        RETURNING id, approved_at
      `);

      const approval = insertResult.rows[0] as any;
      if (!approval) return res.status(409).json({ error: 'This event is already approved.' });

      await logAuditEvent(
        body.tenantId,
        userId,
        'special_event.approved',
        'special_event',
        approval.id,
        null,
        { eventId: body.eventId, totalPool: body.totalPool, employeeCount: body.employees.length },
        req.ip
      );

      logger.info(
        {
          userId,
          tenantId: body.tenantId,
          eventId: body.eventId,
          totalPool: body.totalPool.toFixed(2),
          employeeCount: body.employees.length,
          approvalId: approval.id,
        },
        'Special event tip payout approved'
      );

      res.status(201).json({
        id: approval.id,
        status: 'approved',
        approvedAt: approval.approved_at,
        approvedBy: userId,
        eventId: body.eventId,
        totalPool: body.totalPool,
        employeeCount: body.employees.length,
      });
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Invalid request data', details: error.errors });
      }
      if (error.code === '23505') {
        return res.status(409).json({ error: 'A payout for this event has already been approved.' });
      }
      logger.error({ err: error }, 'Special event approve error');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // POST /api/special-events/send-statements
  // Emails each worked employee their own approved payout for the event --
  // only ever the approved snapshot, same discipline as the weekly
  // /api/tip-payouts/send-statements.
  app.post('/api/special-events/send-statements', async (req: Request, res: Response) => {
    try {
      const { userId } = await getUserIdFromRequest(req);
      if (!userId) return res.status(401).json({ error: 'Authentication required' });

      const profileResult = await db.execute(
        sql`SELECT tenant_id, role FROM user_profiles WHERE id = ${userId}::uuid AND is_active = true LIMIT 1`
      );
      const profile = profileResult.rows[0] as any;
      if (!profile) return res.status(403).json({ error: 'No active profile found' });

      const body = specialEventSendStatementsSchema.parse(req.body);

      const location = await db.execute(sql`
        SELECT id FROM tenants WHERE id = ${body.tenantId}::uuid
          AND (id = ${profile.tenant_id}::uuid OR parent_tenant_id = ${profile.tenant_id}::uuid)
      `);
      if (!location.rows.length) {
        return res.status(403).json({ error: 'Not authorized for this tenant' });
      }

      if (!['manager', 'owner'].includes(profile.role)) {
        return res.status(403).json({ error: 'Only managers or owners can send tip payout statements.' });
      }

      const eventResult = await db.execute(sql`
        SELECT name, event_date FROM special_events
        WHERE id = ${body.eventId}::uuid AND tenant_id = ${body.tenantId}::uuid
        LIMIT 1
      `);
      const event = eventResult.rows[0] as any;
      if (!event) return res.status(404).json({ error: 'Special event not found.' });

      const approvalResult = await db.execute(sql`
        SELECT employee_payouts, status
        FROM special_event_payout_approvals
        WHERE tenant_id = ${body.tenantId}::uuid AND event_id = ${body.eventId}::uuid
        LIMIT 1
      `);
      const approval = approvalResult.rows[0] as any;
      if (!approval || approval.status !== 'approved') {
        return res.status(400).json({ error: 'This event has not been approved yet.' });
      }

      const employeePayouts = (approval.employee_payouts || []) as Array<{
        employee_id: string;
        employee_name: string;
        hours: number;
        payout: number;
      }>;
      if (employeePayouts.length === 0) {
        return res.json({ sent: 0, skipped: [], failed: [] });
      }

      const idList = sql.join(
        employeePayouts.map((e) => sql`${e.employee_id}::uuid`),
        sql`, `
      );
      const emailResult = await db.execute(sql`
        SELECT id, email FROM tip_employees
        WHERE tenant_id = ${body.tenantId}::uuid AND id IN (${idList})
      `);
      const emailByEmployeeId = new Map(
        (emailResult.rows as Array<{ id: string; email: string | null }>).map((row) => [row.id, row.email])
      );

      const eventDate = new Date(`${event.event_date}T00:00:00`).toLocaleDateString('en-US');
      const periodLabel = `the "${event.name}" event on ${eventDate}`;
      const companyName = body.companyName || 'Your employer';

      const skipped: Array<{ employee_id: string; employee_name: string; reason: string }> = [];
      const failed: Array<{ employee_id: string; employee_name: string; reason: string }> = [];
      let sent = 0;

      for (const employee of employeePayouts) {
        const email = emailByEmployeeId.get(employee.employee_id);
        if (!email) {
          skipped.push({
            employee_id: employee.employee_id,
            employee_name: employee.employee_name,
            reason: 'No email on file',
          });
          continue;
        }
        const result = await sendTipPayoutStatementEmail({
          employeeEmail: email,
          employeeName: employee.employee_name,
          companyName,
          periodLabel,
          hours: employee.hours,
          payout: employee.payout,
        });
        if (result.success) {
          sent++;
        } else {
          failed.push({
            employee_id: employee.employee_id,
            employee_name: employee.employee_name,
            reason: result.error || 'Unknown error',
          });
        }
      }

      await logAuditEvent(
        body.tenantId,
        userId,
        'special_event.statements_sent',
        'special_event',
        null,
        null,
        { eventId: body.eventId, sent, skippedCount: skipped.length, failedCount: failed.length },
        req.ip
      );

      res.json({ sent, skipped, failed });
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ error: 'Invalid request data', details: error.errors });
      }
      logger.error({ err: error }, 'Special event send-statements error');
      res.status(500).json({ error: 'Internal server error' });
    }
  });
}
