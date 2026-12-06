-- Add bounded regression-only control. No approval, grant or live records are seeded.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE dbo."AutomationControl" ADD COLUMN IF NOT EXISTS "TestExecution" jsonb;
DO $fn$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='dbo."AutomationControl"'::regclass AND conname='CK_AutomationTestExecution') THEN
 ALTER TABLE dbo."AutomationControl" ADD CONSTRAINT "CK_AutomationTestExecution" CHECK ("TestExecution" IS NULL OR (jsonb_typeof("TestExecution")='object' AND "Mode"='SHADOW' AND NOT ("RoutingEnabled" OR "InternalDispatchEnabled" OR "ExternalDispatchEnabled" OR "HybridDispatchEnabled" OR "CompletionEnabled")));
 END IF;
END $fn$;
COMMIT;
