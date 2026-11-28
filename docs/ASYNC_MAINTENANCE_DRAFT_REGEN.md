# Maintenance Request draft regeneration job

The Web Admin Regenerate AI draft button now queues a PostgreSQL job. The API returns HTTP 202 with a job ID and status in a normal short request. The Python Agent on the AI laptop polls that queue, runs the model and saves the Maintenance Request draft. The report page refreshes every three seconds until the job completes, fails, or is superseded. It can be closed and reopened without losing job status.

## Local PostgreSQL 16 and backend checks: one command

From PowerShell on the development computer:

```powershell
cd C:\Development\seefixmanagement\seefix-api
.\scripts\update-local-draft-jobs-5432.ps1
```

Enter the password for local `postgres` when prompted. The script connects **only** to `127.0.0.1:5432/seefixdb`, checks that the server is PostgreSQL 16, creates a dated `.dump` backup in `C:\Development\seefixmanagement\seefix-db`, applies the single additive draft-job migration, then runs API syntax/tests, Agent tests, and both database contract checks. It overrides any project `.env` database URL only inside its process and restores the previous environment afterward. It is safe to run again; expect “already exists, skipping” notices after the first run. Look for `PASS: Local DB migration, API checks, and Agent checks completed.`

This tests the local DB contract and backend code. A live Agent job additionally requires the Agent process to use this **same** database and a pending-review Facility Issue report. On a separate AI laptop, `127.0.0.1` points to the AI laptop, so its `DATABASE_URL` must instead use the reachable address of this database computer. Once the updated Agent is running, its log must show `[DRAFT WORKER] Started.` The separate Node `SeefixWorker` has no code change for this feature.

On the AI laptop, check the running Agent from PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health | ConvertTo-Json -Depth 5
```

Look for `status: ok`, `components.database.reachable: true`, and `components.draftWorker.running: true`. The API's `/health` endpoint also checks database and Agent reachability when the API is running. A live draft generation cannot be exercised against the current local backup's five reports because none is a pending-review Facility Issue; the one-command script covers the schema and backend code without changing those reports.

## Why this was changed

The old button held a browser request open until Ollama finished. Web Admin applies a 20-second RxJS timeout to ordinary requests. The API Agent client allowed 180 seconds, while the API Vercel function is configured for at most 60 seconds. The browser could show a timeout even when the Agent later saved a valid draft. The new path does no AI work inside the browser/API request.

## Deploy in this order

1. Back up the current production PostgreSQL database.
2. Run the standalone production DDL `db/migrations/2026-11-29-production-maintenance-request-draft-jobs.sql` **against the production database** with `psql -X -v ON_ERROR_STOP=1 -f <full-path-to-file>` or in pgAdmin's Query Tool. It is additive and repeatable. Verify the database name and host before executing it, then check that its final result is `READY` for the intended production database. The local PostgreSQL 16 `seefixdb` on port 5432 has already been updated; production has not been changed by this work.
3. Deploy `seefix-agents` to the AI laptop and restart the `SeefixAgent` service from an elevated PowerShell window. Startup logs should show `[DRAFT WORKER] Started.` The separate Node `SeefixWorker` service does not need new code or configuration for this feature.
4. Deploy `seefix-api`, then `seefix-web-admin`. Keep all three on the same PostgreSQL database.

Do not deploy the new API before the migration: report detail now reads the job table. Do not use the new button until the updated Agent is running: jobs will remain PENDING.

## Check the result

Open a pending-review Facility Issue report, click Regenerate AI draft once, and inspect the browser Network panel. The POST should return **202 Accepted** promptly. The page shows queued or generating, then the saved draft. Internal and Procurement become available when a DRAFT exists. Repeated clicks while a job is active return the existing job; they do not queue duplicate AI runs.

If the job says FAILED, check the current `SeefixAgent` log for `[DRAFT WORKER] Failed job`. A failure remains visible rather than reporting a false success; fixing the cause and clicking Regenerate creates a new job. If the Agent process stops during work, stale jobs are requeued after `SEEFIX_AGENT_STALE_MINUTES` (30 minutes by default), up to three attempts.

Read-only database status query:

```sql
SELECT r."ReportNo", j."Id", j."Status", j."AttemptCount",
       j."CreatedAt", j."ClaimedAt", j."FinishedAt", j."LastError"
FROM "dbo"."MaintenanceRequestDraftJobs" j
JOIN "dbo"."Reports" r ON r."Id" = j."ReportId"
WHERE r."ReportNo" = 'RPT-2026-000011'
ORDER BY j."CreatedAt" DESC;
```

The API sends only job ID, status, and timestamps to the browser; the detailed error remains in Agent logs and the database. Existing report reviews and authorization remain authoritative. If a report is routed or closed before the draft is saved, the Agent's report and job checks prevent a late draft from being applied.
