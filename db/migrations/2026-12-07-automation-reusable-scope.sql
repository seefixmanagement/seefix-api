-- Add explicit reusable exact scope variants. No approval or business record is created.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE dbo."CapabilityPolicies" ADD COLUMN IF NOT EXISTS "ScopeVariants" jsonb NOT NULL DEFAULT '[]'::jsonb;
DO $fn$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='dbo."CapabilityPolicies"'::regclass AND conname='CK_AutomationScopeVariants') THEN
 ALTER TABLE dbo."CapabilityPolicies" ADD CONSTRAINT "CK_AutomationScopeVariants" CHECK (jsonb_typeof("ScopeVariants")='array' AND jsonb_array_length("ScopeVariants")<=20);
 END IF;
END $fn$;
COMMIT;
