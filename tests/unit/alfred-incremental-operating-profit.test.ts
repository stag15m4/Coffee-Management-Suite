import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Express, Request, Response } from 'express';

const mocks = vi.hoisted(() => ({ getApiAuth: vi.fn(), report: vi.fn(), execute: vi.fn(), log: vi.fn() }));
vi.mock('../../server/db', () => ({ db: { execute: mocks.execute } }));
vi.mock('../../server/service-auth', () => ({ getApiAuth: mocks.getApiAuth }));
vi.mock('../../server/logger', () => ({ default: { info: mocks.log, warn: mocks.log, error: mocks.log } }));
vi.mock('../../server/qboService', () => ({ getIncrementalOperatingProfit: mocks.report }));
import { registerAlfredRoutes } from '../../server/routes/alfred';

const tenant = '00000000-0000-0000-0000-000000000001';
const auth = { authenticated: true, isServiceToken: true, tenantForbidden: false, tenantId: tenant };
let handler: (req: Request, res: Response) => Promise<unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ALFRED_SERVICE_TOKEN = 'test-token';
  mocks.getApiAuth.mockResolvedValue(auth);
  registerAlfredRoutes({
    get: (path: string, h: typeof handler) => {
      if (path === '/api/alfred/incremental-operating-profit') handler = h;
    },
    post: () => {},
  } as unknown as Express);
});

async function request(query: Record<string, string> = { as_of: '2026-12-27' }) {
  const res = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  await handler({ query } as unknown as Request, res as unknown as Response);
  return res;
}

describe('Alfred operating profit read contract', () => {
  it.each([
    [{ ...auth, authenticated: false }, 401],
    [{ ...auth, isServiceToken: false }, 401],
    [{ ...auth, tenantForbidden: true }, 403],
    [{ ...auth, tenantId: null }, 400],
  ])('rejects unauthorized or ambiguous scope before fetching the report', async (result, status) => {
    mocks.getApiAuth.mockResolvedValueOnce(result);
    const res = await request();
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.any(String) }));
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it('rejects invalid dates before fetching', async () => {
    const res = await request({ as_of: '2026-02-30' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it('returns the report only for the authorized tenant', async () => {
    mocks.report.mockResolvedValueOnce({ incrementalOperatingMarginPercent: 56.9 });
    const res = await request();
    expect(mocks.report).toHaveBeenCalledWith(tenant, '2026-12-27');
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: tenant,
        incrementalOperatingMarginPercent: 56.9,
        message: expect.any(String),
      })
    );
  });
  it('does not substitute zero or leak upstream details when QBO fails', async () => {
    mocks.report.mockRejectedValueOnce(new Error('private upstream response'));
    const res = await request();
    expect(res.status).toHaveBeenCalledWith(502);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('private upstream response');
  });
});
