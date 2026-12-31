import { db } from '../db';
import { sql } from 'drizzle-orm';

/** Check the active location's opt-in lead delegation, without granting manager privileges. */
export async function canManageTipPayouts(userId: string, tenantId: string, role: string): Promise<boolean> {
  if (role === 'owner' || role === 'manager') return true;
  if (role !== 'lead') return false;
  const result = await db.execute(sql`
    SELECT 1 FROM tenant_role_settings s
    JOIN tenants t ON t.id = s.tenant_id AND t.is_active = true
    JOIN user_profiles p ON p.id = ${userId}::uuid AND p.is_active = true
    LEFT JOIN user_tenant_assignments a ON a.user_id = p.id AND a.tenant_id = t.id AND a.is_active = true
    WHERE s.tenant_id = ${tenantId}::uuid AND s.role = 'lead'
      AND s.manage_tip_payouts = true
      AND ((p.tenant_id = t.id AND p.role = 'lead') OR (a.role = 'lead' AND p.tenant_id <> t.id))
    LIMIT 1
  `);
  return result.rows.length > 0;
}
