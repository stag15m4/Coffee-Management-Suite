-- Migration 167: Keep PTO separate from worked hours used for tip payouts
-- Requires migrations 007 and 154. Apply before deploying the PTO entry screen.
BEGIN;
ALTER TABLE public.tip_employee_hours
  ADD COLUMN IF NOT EXISTS pto_hours numeric(6,2) NOT NULL DEFAULT 0
  CHECK (pto_hours >= 0 AND pto_hours <= 168);
COMMENT ON COLUMN public.tip_employee_hours.hours IS
  'Worked hours only, excluding PTO. Used for tip distribution.';
COMMENT ON COLUMN public.tip_employee_hours.pto_hours IS
  'Manually recorded PTO reference hours; never part of tip distribution, payroll authorization, or leave balances.';
COMMIT;
