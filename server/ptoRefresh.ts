import { sql } from 'drizzle-orm';
import { db } from './db';
import { log } from './index';

async function refresh() {
  try {
    await db.execute(sql`SELECT refresh_all_pto_balances()`);
  } catch (error) {
    log(`PTO refresh failed: ${error instanceof Error ? error.message : String(error)}`, 'pto');
  }
}

export function startPtoRefreshScheduler() {
  setTimeout(refresh, 60_000);
  setInterval(refresh, 24 * 60 * 60 * 1000);
}
