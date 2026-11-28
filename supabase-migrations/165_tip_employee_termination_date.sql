-- Migration 165: Tip employee termination date
-- Lets a manager deactivate a terminated employee immediately while still
-- correctly counting their hours for the partial week containing their
-- last day. Without this, the only way to avoid losing an employee's
-- rightful tip-pool share for that week was to wait to deactivate them
-- until after the week's payout was calculated and approved.

ALTER TABLE tip_employees ADD COLUMN IF NOT EXISTS termination_date DATE;
