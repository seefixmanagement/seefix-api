-- Explicit authorization and verified scope for coordination-only maintenance orders.
-- Existing records remain unverified; no clearance is inferred or manufactured.
BEGIN;
ALTER TABLE dbo."DispatchReadiness" ADD COLUMN IF NOT EXISTS "SafetyClearanceReference" text, ADD COLUMN IF NOT EXISTS "VerifiedScopeOfWork" text;
COMMIT;
