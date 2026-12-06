# SEEFIX Automation: policy KB and shadow rollout

Status: initial implementation; **shadow only**. No automatic business authorization.

## Implemented
- `src/services/automation-policy.js` — 16 draft rules in four phases, strict matching; all outputs set executionAllowed=false.
- `db/migrations/2026-12-06-automation-shadow-policy.sql` — same rules seeded into MaintenancePolicyVersions and a durable AutomationShadowDecisions history. AutomationRunShadowOnce selects one pending review, pending assignment or assessed completion by current report priority then age.
- `GET /api/maintenance/automation/shadow` — latest 25 evaluations, maintenance staff/supervisor/admin only.
- Worker opt-in JOB_AUTOMATION_SHADOW and Action Center shadow activity panel.
- `docs/automation-defect-catalog-draft.json` — review corpus, illustrative examples across all eight categories; not executable and not verified UCLM policy.

## Rules and limitations
The four matrices cover maintenance routing (INTERNAL/PROCUREMENT/NO_ACTION/DUPLICATE), dispatch (internal/external/hybrid), completion (complete/rework/evidence review), and workflow dependencies/retry. A complete strict match yields a **proposal**, conflicting or unknown evidence yields HUMAN_REVIEW. The database job currently collects only existing safe-to-read fields. It intentionally omits authoritative authenticity, qualifications, capability, duplicate confirmation, readiness and sign-off fields until their integrations exist. Consequently many or all real observations will be HUMAN_REVIEW. It does not use a vector database or another model. It is not the finished autonomous orchestration queue.

## Current contract to retain
Existing API creates a Work Order or Procurement handoff after maintenance review. WorkOrderAssignments already exists. Procurement records outcomes manually. Work starts manually. External providers can be name-only; a registered system operator/coordinator and a verified delivery channel must be defined before external automation. A completed Procurement outcome does not prove materials have arrived. Never grant an arbitrary worker access or impersonate a human supervisor.

## Required facts and source owners
| Data | Authoritative source | Required content |
| --- | --- | --- |
| Internal capability rules | UCLM maintenance office | Defect code, scope limits, permitted trade, material/specialist thresholds, approved policy reference |
| Worker qualifications | Authorized staff directory | Actual user ID, trade, skill IDs, evidence/expiry, allowed scope |
| Availability | Maintenance schedule | User ID, shift, availability period, leave, active reservations |
| Materials and readiness | Maintenance/Procurement | Availability, equipment, access, work permit, approval/reference |
| External assignment | Procurement outcome | Execution type, approved party, responsible lead/contact, delivery channel, internal coordinator or authorized account |
| Duplicate verification | Authorized incident review | Exact asset/location/incident, active target report, new risk comparison |
| No action verification | Approved policy and sufficient evidence | Independent evidence, no unresolved hidden hazard, reason |
| Completion eligibility | Approved completion policy | Defect scope, authenticity result, required functional evidence/sign-off, contradictions |
| Source documents | UCLM authorized owner | SOP title, version, approval date, source location, scope, review date |

Use docs/automation-defect-catalog-draft.json to start the policy review. Never seed fictional employees, shifts, certifications, inventory, external providers or approved UCLM policies into production. Historical outcomes provide supporting context but not authority. Policy revisions must be versioned and tested; no direct activation in this phase.

## Isolated rehearsal
1. Use a disposable current-schema database copy (not production) and back it up. The September baseline alone lacks current MaintenanceReviews/PENDING_REVIEW and assignment contracts.
2. From the API repository run `psql -X -v ON_ERROR_STOP=1 -f db/migrations/2026-12-06-automation-shadow-policy.sql` using the isolated database connection environment. Verify target first.
3. From the worker repository point DATABASE_URL at the same isolated database, enable JOB_AUTOMATION_SHADOW=on, set AUTOMATION_SHADOW_POLL_MS=5000. Existing jobs can be disabled in that isolated worker if only shadow is being rehearsed.
4. Run npm ci, npm test, npm run once; use npm start for continuous rehearsal. Confirm no business state changes, no user notifications, no actual dispatch.
5. Point API and Web Admin at the same isolated environment. Open Maintenance > Action Center. The panel polls every 15 seconds; recorded evaluations are history, not a worker heartbeat. Missing migration displays an unavailable state.
6. Stop by setting JOB_AUTOMATION_SHADOW=off and restarting the worker. Existing manual workflows do not depend on the new migration.

## Release gates not yet completed
- Live schema reconciliation, migration rehearsal and real role/permission checks.
- Trusted worker, capability, resource, authenticity and sign-off data adapters; actual KB/SOP approval and evidence-based defect specialization.
- Transactional business action services with explicit system actor, idempotency, fencing, stale decision checks, reservations and manual override.
- External coordinator/access, delivery/acknowledgment, hybrid crew handling and Procurement outcome readiness.
- Server-enforced Reporter and completion authenticity; no credentials embedded in clients.
- Rust inference/decision contract changes as necessary, early safety alerts independent of full assessment, measured latency.
- Automatic eligible completion only with required technical verification.
- End-to-end regression, production cutover and rollback. No automatic live actions until approved policy and validated data exist.
