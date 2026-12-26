import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';

it('preserves worked hours, defaults historical PTO to zero, and keeps PTO on work-only updates', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE tip_employee_hours (id integer PRIMARY KEY, hours numeric);
      INSERT INTO tip_employee_hours VALUES (1, 32);`);
    const migration = readFileSync(new URL('../../supabase-migrations/167_tip_pto_hours.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    expect((await db.query('SELECT hours, pto_hours FROM tip_employee_hours')).rows).toEqual([
      { hours: '32', pto_hours: '0.00' },
    ]);
    await db.exec('UPDATE tip_employee_hours SET pto_hours = 8; UPDATE tip_employee_hours SET hours = 24;');
    expect((await db.query('SELECT hours, pto_hours FROM tip_employee_hours')).rows).toEqual([
      { hours: '24', pto_hours: '8.00' },
    ]);
    await expect(db.exec('UPDATE tip_employee_hours SET pto_hours = -1')).rejects.toThrow();
    await expect(db.exec('UPDATE tip_employee_hours SET pto_hours = 169')).rejects.toThrow();
    await expect(db.exec('UPDATE tip_employee_hours SET pto_hours = NULL')).rejects.toThrow();
  } finally {
    await db.close();
  }
}, 30000);
