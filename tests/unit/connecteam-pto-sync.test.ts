import { afterEach, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('../../server/db', () => ({ db: { execute: mocks.execute } }));
vi.mock('../../server/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { syncHoursForTenant } from '../../server/connecteamService';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('clears stale tip work for an explicitly returned PTO-only user without overwriting PTO references', async () => {
  mocks.execute
    .mockResolvedValueOnce({ rows: [{ api_key: 'test-key', time_clock_id: '123' }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({
      rows: [{ connecteam_user_id: '42', tip_employee_id: '00000000-0000-0000-0000-000000000002' }],
    })
    .mockResolvedValue({ rows: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: { timeActivitiesByUsers: [{ userId: 42, shifts: [], timeOffs: [{ id: 'leave' }] }] },
      }),
    })
  );
  const result = await syncHoursForTenant('00000000-0000-0000-0000-000000000001', '2026-08-24', '2026-08-30');
  expect(result.entriesUpserted).toBe(1);
  const query = new PgDialect().sqlToQuery(mocks.execute.mock.calls[3][0]);
  expect(query.sql).toContain('INSERT INTO tip_employee_hours');
  expect(query.sql).not.toContain('pto_hours');
  expect(query.params.slice(-2)).toEqual([0, 0]);
});

it('leaves stored hours alone when the API returns no activities', async () => {
  mocks.execute
    .mockReset()
    .mockResolvedValueOnce({ rows: [{ api_key: 'test-key', time_clock_id: '123' }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({
      rows: [{ connecteam_user_id: '42', tip_employee_id: '00000000-0000-0000-0000-000000000002' }],
    })
    .mockResolvedValue({ rows: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { timeActivitiesByUsers: [] } }),
    })
  );
  const result = await syncHoursForTenant('00000000-0000-0000-0000-000000000001', '2026-08-24', '2026-08-30');
  expect(result.entriesUpserted).toBe(0);
  expect(mocks.execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query).sql).join('\n')).not.toContain(
    'INSERT INTO tip_employee_hours'
  );
});
