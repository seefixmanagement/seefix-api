BEGIN;
ALTER TABLE dbo."ExternalDispatches" ADD COLUMN IF NOT EXISTS "AdministrativeOnly" boolean NOT NULL DEFAULT false;
COMMIT;
