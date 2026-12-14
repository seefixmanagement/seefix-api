-- A supervisor-assigned coordinator has no automation job. Keep all historical dispatch facts.
ALTER TABLE dbo."ExternalDispatches" ALTER COLUMN "JobId" DROP NOT NULL;
