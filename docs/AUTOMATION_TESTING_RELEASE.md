# Simplified V3 test and release scope

**Current POC setup:** follow [the locked architecture](SIMPLIFIED_V3_ARCHITECTURE_AUDIT.md) and [S10 cleanup](S10_DEPENDENCY_CLEANUP.md). The original enterprise acceptance instructions below are retained as historical/scoped test reference, not ordinary setup prerequisites. Use one simple automatic/manual control and one routine test case; no mandatory policy-matrix activation, external/hybrid dispatch, or enterprise certification. The existing scoped demo grant remains isolated. Production remains manual/off until S11/S12.

---

# Automation test-release scope and outstanding gates (2026-12-06)

## Scope
Spatial mapping (tracker 13.01) is a separate panel correction, not a dependency of automated dispatch. Use current registered location identifiers and do not fabricate geometry.

Resource readiness (02.05) is implemented through the existing authorized supervisor's revision-bound attestation of material, equipment, site access and authorization. Each must be true, current, unexpired, and attributable before dispatch. A missing or false fact waits; changing the verified facts wakes the workflow. A separate inventory/ERP integration is optional and not a release prerequisite. No stock, actual skills, staff schedule, or campus approval is inferred from public knowledge.

## Before the one-time owner setup
- Review the CI-verified candidate commits for all five repositories. Keep production autonomous switches off.
- Use the existing single development/test Neon environment; no additional database branch or deployment is required. Disposable CI fixtures remain separate. Live demo records must be explicitly identified; do not represent fixture qualifications or policies as institutional facts.
- From the API repository, inspect the selected database without modification:
  `node scripts/update-database.js --check-only`
  The output reports missing base columns, Automation columns and key functions. A compatible base is not a proof of complete live-schema parity. No database password is printed.
- On the existing development/test target, run the updater only when a migration is outstanding, with the exact confirmed target. It applies the 13 released migrations together. Check again after applying. The owner confirmed all 13 applied and postflight passed on 7 December.
- Configure the real detector and shared machine execution key in API/Worker environment during the consolidated setup. No credential in mobile/web. A mock detector is acceptable only for disposable fixture workflow tests; never count it as real authenticity accuracy.
- Deploy the tested API and Web Admin builds, test Mobile Reporter build, and update existing Rust/Worker services once. Keep the existing Ollama model unless benchmark results justify changes.
- Import reviewed public reference summaries, approve test matrix and narrowly scoped capability/completion policies, record verified test staff shifts/qualifications and actual or clearly labelled fixture readiness.
- Use JOB_AUTOMATION_WORKFLOW=on and JOB_AUTOMATION_SHADOW=off for the durable queue. Start in SHADOW, verify current worker heartbeat, then enable only the paths being tested. The independent safety lane is opt-in with JOB_SAFETY_TRIAGE. Do not enable all paths in production solely on the strength of fixture CI.

## Acceptance checks
1. Report upload (direct and multipart); real detector PASS, rejected/inconclusive and outage.
2. Routine internal routing, four independently verified readiness gates, qualified available crew and one reservation per active assignment.
3. Wait on missing worker/resources; resume on verified change; safe manual reset.
4. Procurement review, approved outcome, external/hybrid assignment; actual delivery and acknowledgment recorded before manual start.
5. Duplicate/no-action independent evidence; critical risk must be referred for human review.
6. Completion evidence version/digest, repair/rework and required independent sign-off.
7. Action Center: all open tasks default, current-revision exceptions only on request, role scope, outage fallback, pause.
8. Advisory KB/RAG: document provenance, revoked/stale references excluded, no executable policy created from references.
9. Real AI laptop: repeated single/multi-image critical and routine assessments, queue wait and safety alert timing, end-to-end latency. Record actual results, never extrapolate fixture measurements.
10. Production activation only after separate release approval, actual data verification and smoke tests.

## What is still not certified
The 204-entry defect catalog is draft review material; no technical institutional validation asserted. Real detector accuracy, real Ollama performance, full cross-component browser/device regression, actual historical agreement and production cutover remain release gates. Source-level or isolated CI success does not certify any of these.

## Local inference benchmark (no database writes)
The Rust repository now contains `examples/assessment_benchmark.rs`. Create a JSON manifest of independently reviewed cases, each containing `id`, `images` (1–5 authorized local image paths relative to the manifest), and `expected_min_urgency` (Low, Medium, High or Critical). Use both routine and safety-critical examples and distinct single-/multi-photo cases; do not fabricate ground truth.

From the Rust repository on the AI laptop with Ollama running:

```powershell
cargo run --release --example assessment_benchmark -- .\benchmark-cases.json .\benchmark-results.json 3
```

The command uses the same image preparation, contact sheet, compact visual assessment and hard safety floors, with a 75-second inference deadline. It does not read/write Neon, test detector accuracy or measure service queue latency. Run in a controlled test session so it does not compete with campus jobs. It records actual per-case output, minimum urgency agreement, latency percentiles and failures. A minimum-urgency pass is not a complete accuracy assessment.

The completion worker now sends all 1–5 original images and 1–5 completion images in separate before/after groups. The API recognizes the new maintenance-visual-evidence-2 contract and checks submitted/distinct counts against current authenticated evidence; legacy v1 only covers single-before cases. Incomplete coverage or duplicate bytes cannot authorize automatic closure. Qualified sign-off remains mandatory where required. Real multi-view model accuracy still needs acceptance.

## Offline historical agreement (read-only)
Use an independently reviewed, de-identified JSON array of `{name, phase, facts, expectedAction}` cases. Do not infer the expected action from the evaluator. Keep the case file local; never commit private campus records. Run:

```powershell
node scripts/automation-policy-replay.js .\\reviewed-cases.json --require-agreement
```

The report separates labeled from unlabeled cases, agreement/disagreement by phase, and every non-executable decision. Strict mode returns nonzero for empty, unlabeled or disagreeing cases. This measures agreement with supplied labels, not safety certification or institutional approval; a reviewer must inspect disagreements and label provenance before release.

## Consolidated release regression and operational acceptance

The API cross-component release regression builds pinned Rust, Mobile Reporter and Web Admin sources, exercises the actual Rust loopback process through the API client (with a deliberately unavailable DB and a local Ollama model-tag fixture), and runs both client test/build suites. The separate Automation PostgreSQL CI exercises real API and Worker code on disposable data. These are complementary checks; they are not a live full browser/device business-flow test.

The Rust scheduler now prefers fast report requests over background inference and admits a background request after at most three priority admissions while both lanes wait. It does not preempt a running model call or change the urgency assigned by assessment. Review logs for `lane=Report` / `lane=SafetyReport` / `lane=Background` and `queue_wait_ms`. The independent opt-in safety lane is not enabled by this change. Real safety latency and priority behavior under load must still be measured.

For approved provider testing only, create a separate local provider environment and a manifest array of `{id, image, expectedStatus, approvedForTransfer:true}`. Use independently labeled genuine, synthetic and ambiguous cases, with relative paths inside the manifest directory. Do not put private images, labels, credentials or outputs into Git. Run once with explicit authorization:

```powershell
node scripts/detector-acceptance.js .\\detector-cases.json .\\detector-results.json .\\approved-provider.env --approved-image-transfer
```

This sends only approved original image bytes to the configured HTTPS detector, measures agreement, false passes, denied genuine cases, outages and p50/p95 request latency, and writes a new local output. An outage or failed strict gate is never a PASS. It does not enable production screening, change the database or authorize automation. The API binds current provider version and exact screened SHA-256 transactionally to completion/report evidence.

For the final owner session, collect the Rust benchmark report (representative critical and routine single/multi-photo cases), approved detector report, independently reviewed historical replay results, verified existing development/test migration and postflight, and actual browser/device-to-completion smoke results. Review the actual institutional policy and qualifications/readiness records. Do not activate production autonomous execution until these separate gates pass and the owner explicitly authorizes the permitted paths. No release percentage substitutes for these records.

### Read-only operational inventory

After deploying once, run this against the exact intended Neon database with your local API environment. It checks the schema, every autonomous-path flag, exact active approved matrix, aggregate capability/completion policies, current qualification and availability counts, revision-bound readiness, recent lane heartbeats and actual seven-day report-creation-to-safety-escalation age percentiles. It prints no credentials, user identities or approval text and uses a read-only transaction. A local detector configuration is not proof of Vercel configuration or provider accuracy.

```powershell
node scripts/verify-release-readiness.js .env HOST/DATABASE .\\release-readiness.json
```

No inventory result authorizes activation. Review the outputs alongside the independently labeled image, Ollama, historical replay and actual device/browser acceptance evidence. Empty samples are not a measured latency result.

### One-pass evidence collection on the AI laptop

Run after the consolidated deployment, on the AI laptop with the API checkout/dependencies and Rust checkout available, in a controlled test session with Ollama available. Create a private `release-inputs.json` outside the repositories with relative paths to the reviewed inputs (absolute paths are allowed for these local file references), the exact intended database target, repeats (1–20), and explicit approval switches. Example placeholders only; never commit secrets or campus data:

```json
{
  "apiEnv": "local-api.env",
  "databaseTarget": "HOST/DATABASE",
  "providerEnv": "approved-provider.env",
  "detectorManifest": "detector-cases.json",
  "historicalManifest": "reviewed-cases.json",
  "assessmentManifest": "benchmark-cases.json",
  "rustRepo": "C:/Development/seefix-agents-rust",
  "repeats": 3,
  "approvedImageTransfer": true,
  "controlledBenchmarkSession": true
}
```

Set the two approval switches only after actual authorization. Run:

```powershell
node scripts/run-release-acceptance.js C:\\private\\release-inputs.json C:\\private\\release-evidence-01 --collect-evidence
```

The output directory must be new. All four commands are attempted once and failures are recorded in `summary.json`; no automatic retries, production changes or activation. The command can take substantial time on the AI laptop. Review the resulting evidence; this is not an authorization engine and cannot replace independent browser/native client acceptance or institutional approval. Existing running inference may distort timing, so arrange a controlled session before confirming the benchmark switch.

### Automated live regression (existing single environment)

Run `npm run regression:live -- --case-file C:\\private\\live-cases.json --output C:\\private\\live-regression.json` from the API checkout. Set `SEEFIX_REGRESSION_ADMIN_PASSWORD` and `SEEFIX_REGRESSION_REPORTER_PASSWORD` locally (or `SEEFIX_REGRESSION_PASSWORD` for shared test-only credentials). Default account emails are the existing test accounts; override with `SEEFIX_REGRESSION_ADMIN_EMAIL` and `SEEFIX_REGRESSION_REPORTER_EMAIL`. Never commit passwords or results.

A case file contains an array of `{id,reportNo,expected,reporterAccess?}` records for existing identified test reports. Replace the example ID and expectations with reviewed test values:

```json
[
  {
    "id": "00000000-0000-4000-8000-000000000001",
    "reportNo": "RPT-2026-000001",
    "expected": {
      "status": "PENDING_REVIEW",
      "agentStatus": "COMPLETED",
      "urgency": "High",
      "minPriority": 75,
      "routingAction": "HUMAN_REVIEW",
      "routeCandidate": null,
      "nextAction": "PROMPT_QUALIFIED_SAFETY_REVIEW",
      "safetySignal": "ASSESSMENT_CRITICAL",
      "routingJobStatus": "HUMAN_REVIEW_REQUIRED"
    }
  }
]
```

Single-report convenience options: `--report-id UUID --report-no RPT-YYYY-NNNNNN --expect-status PENDING_REVIEW --expect-urgency High --expect-priority-min 75 --expect-routing HUMAN_REVIEW --expect-next-action PROMPT_QUALIFIED_SAFETY_REVIEW --expect-safety ASSESSMENT_CRITICAL --expect-routing-job HUMAN_REVIEW_REQUIRED`. Optional bounded polling: `--wait-seconds 120`.

The runner checks live API/Agent/database health, both test sessions, RBAC, SHADOW mode, machine endpoint configuration, current heartbeats, existing report details, explicitly expected routing/dispatch/completion states, recent queue and safety telemetry, and available timestamps. It performs only login POSTs and GETs against the exact existing API origin, never sends image bytes, changes mode, writes business records or triggers dispatch. Missing recent telemetry is BLOCKED, not a pass. It exits nonzero on failed or blocked assertions; the output file must be new.

The existing PostgreSQL workflow integration suite can be run automatically by GitHub Actions on main or manually using workflow_dispatch. It covers real API/Worker mutations with disposable CI fixture records; it does not touch the live database. The live runner does not replace these mutation tests or prove model/provider accuracy. Full live autonomous end-to-end execution remains gated by approved test-scope operational records and explicit activation; do not mark it passed from read-only observations.

Routing proposals include advisory planning (routeCandidate, nextAction, blockingReasons and executionAuthorized=false) alongside authoritative action. An exact approved capability and scope may suggest INTERNAL/PROCUREMENT even when safety or evidence requires review; missing matrix or scope never invents an institutional route. No safety or execution gate is loosened. GET the report decision endpoint for a fresh plan; durable historical job advice is not rewritten.

### Single consolidated CI regression

Use the **SEEFIX consolidated regression** workflow in Actions (Run workflow, main), or from an already authenticated GitHub CLI: `gh workflow run full-regression.yml --ref main`. The workflow reuses the existing API, PostgreSQL mutation and pinned cross-component suites in parallel, fails if any suite fails or is skipped, and never connects to live Neon. Disposable CI fixtures do not require an owner-created environment. Live checks remain separate: `npm run regression:live`. These commands are complementary; neither authorizes global autonomous activation. Login requests update normal LastLoginAt metadata, but the live runner makes no business-record mutations.

### Automated real report submission and assessment

Use a dedicated existing local test reporter with **no active report**; the script refuses to submit if the account has an active record and never cancels it. An existing test report can be observed with regression:live instead. No extra database is required. Supply a private manifest, reviewed original images under its directory, the local test credentials described above, and both explicit flags:

```powershell
npm.cmd run regression:reports -- --case-file C:\private\report-cases.json --approved-image-transfer --cancel-created
```

Example manifest (review labels independently; do not fabricate image provenance):
```json
[
  {"name":"routine-direct","transport":"direct","images":["images/routine.jpg"],"approvedForTransfer":true,"building":"Example registered building","description":"Describe visible maintenance issue","expectedMinUrgency":"Low"},
  {"name":"safety-multipart","transport":"multipart","images":["images/safety.jpg"],"approvedForTransfer":true,"building":"Example registered building","description":"Describe visible safety issue","expectedMinUrgency":"High","expectedSafetySignal":"ASSESSMENT_CRITICAL"}
]
```

The runner checks SHADOW and all execution switches off, submits one case at a time through the actual API, waits for the Rust assessment, checks urgency/category/attachments, records available database and wall times, and cancels only its own revision-identified unreviewed reports using exact reporter/clientReportId/description checks. It stops on failure, never fabricates approvals or changes work orders, and does not erase cancelled history or notifications. Signed uploads use the existing Cloudinary cleanup for unclaimed assets. Multipart fixtures are capped at 3 MiB total for Vercel; use direct upload for larger sets. The reporter must have no active report; do not cancel unrelated reports to satisfy preflight. A lost connection or interrupted process may require inspection of the saved journal. Real dispatch, actual external delivery, qualified physical inspection and autonomous completion are not tested by this runner; the disposable CI mutation suites exercise their software contracts.

### Reusable approved scope variants

Migration 14 adds ScopeVariants to capability policies, without seeding approvals or activating execution. Apply it on the same existing Neon target only. A supervisor/Admin can create a capability with scopeVariants: [{requiredService,requiredCapability,scopeOfWork}] and confirmReviewedVariants:true. Up to 20 exact reviewed alternatives share one policy and completion policy. Ambiguous matches, unapproved wording, changed scope or changed qualifications fail closed; no fuzzy similarity or AI-generated approval. Existing policies remain valid with an empty variants array. No live approvals are fabricated by migration.

### Bounded autonomous regression (migration 15)

An Admin may explicitly authorize a short regression grant through PUT /api/automation/workflow/control using mode SHADOW, all global flags false, and testExecution: {confirmTestOnly:true,approvalReference,reportIds,paths,expiresAt}. The exact active matrix reference must begin REGRESSION TEST:, report IDs must be run-marked records owned by dedicated regression-*@seefix.local reporter accounts, and expiry is at most one hour. Only admin.test@seefix.local can authorize. Only selected routing, internal dispatch and completion tasks can execute; unlisted reports remain shadow. Internal dispatch requires test-only selected personnel and all normal readiness/qualification gates. External/hybrid dispatch is blocked in live scoped mode; procurement routing is blocked if any configured procurement email recipients exist. In-app notifications remain part of the test workflow. Actual external delivery is tested separately with disposable CI fixtures. Normal control updates without testExecution and policy changes clear the grant. A regression matrix cannot authorize global autonomous execution. No live approvals or test accounts are fabricated by migration.

Ordinary live and report regression scripts refuse a stored test grant, even an expired one. Clear it using the ordinary SHADOW control update (no testExecution field) before using those commands. Readiness also reports the stored grant as not fully off.

### Bounded live autonomous regression runner

With reviewed regression-only matrix, dedicated run-marked existing reports, approved scopes and other genuine readiness facts already in place, run `npm.cmd run regression:autonomous -- --case-file C:\\private\\scoped-cases.json --approve-test-execution`. Set SEEFIX_REGRESSION_ADMIN_PASSWORD securely. Example manifest (replace identifiers and expectations with reviewed cases):

```json
{
  "approvalReference": "REGRESSION TEST: fixture",
  "paths": [
    "ROUTING"
  ],
  "waitSeconds": 10,
  "cases": [
    {
      "id": "00000000-0000-4000-8000-000000000001",
      "reportNo": "RPT-2026-000001",
      "expected": {
        "route": "INTERNAL",
        "workOrderStatus": "PENDING_ASSIGNMENT"
      }
    }
  ]
}
```

The runner verifies a clean SHADOW state and active matrix, snapshots expected transitions, installs a uniquely identified bounded grant, polls the real API and conditionally revokes only its own grant in finally. A preexisting grant is not overwritten. A state already true at baseline cannot be counted as a newly executed transition. Missing prerequisites fail; no simulated physical completion, fake detector PASS, staff qualification, readiness or procurement approvals are created. A process interruption can leave the grant until bounded expiry; clear only the identified grant or use the authorized emergency pause. Global switches remain off. External/hybrid dispatch remains covered by disposable CI, not live delivery.

### Demo bootstrap (single existing test database)

Create a reviewed local JSON manifest with runId, confirmDemoOnly:true, confirmReviewedScopes:true and capabilities containing category, defectCode, requiredService, requiredCapability, exactScopeOfWork, scopeConditions, route, verificationMode, minimumImages and allowRoutineRework. Run npm run regression:bootstrap -- --case-file PRIVATE.json --output NEW.json for a plan. Explicitly add --apply-demo --confirm-target ep-dry-mud-bd6ff816-pooler.c-8.us-east-2.aws.neon.tech/seefixdb to apply using a private SEEFIX_DEMO_PASSWORD (16–72 characters). Creates new marked reporter/worker accounts and one regression-only matrix with one-hour expiry, matching active category skills and simulated availability; refuses existing active matrices or duplicate IDs. It does not create a grant, readiness confirmation, image verdict, real procurement approval or sign-off. Only use reviewed low-risk demonstration scopes. Test-only workers are excluded from ordinary automatic ranking; do not manually assign them to real work. Existing reports and user records are preserved. The generated journal is required for later test steps. No database migration needed.

### Consolidated closure command

`npm run regression:full -- --offline NEW_DIR` validates the 204-entry unapproved catalog structure and 22 explicit synthetic demonstration replay expectations. Missing external stages are BLOCKED and exit code is nonzero; this is intentional. For configured stages: `npm run regression:full -- PRIVATE-INPUTS.json NEW_DIR --run`. Inputs: apiEnv, bootstrapManifest, approveDemoBootstrap, providerEnv, detectorManifest, approvedImageTransfer, liveManifest, reportManifest, approveReportCreationAndCancellation, scopedManifest, approveScopedExecution, historicalManifest, rustRepo, assessmentManifest, controlledBenchmarkSession, repeats. Each flag defaults off and each missing stage is BLOCKED. Mutating stages require a readiness manifest and stop after preceding enabled failures. The bootstrap, report and scoped stages have separate prerequisites: report regression cancels its own reports, so scoped regression must use separately prepared existing marked reports and reviewed readiness. No new environment, migration, provider credentials or physical evidence is invented. The separate consolidated GitHub workflow verifies API, database mutation and cross-component contracts. The local command does not certify global cutover.

### Unified DeepAI screening

Use the existing Mobile Reporter DeepAI upload/query protocol through the API for both report and completion evidence. See IMAGE_DETECTOR_CONTRACT.md. The acceptance runner tests this exact adapter, not an unrelated detector. No global enforcement change or new environment is implied. Set the explicit DeepAI approval switch only after provider access/transfer approval.

Image quality and explicit evidence review now use the DeepAI adapter revision deepai-upload-query-v2-quality. Independent generated pixel fixtures verify dark, blurred/flat and detailed JPEG/PNG/WebP decoding. The eleven uploaded owner samples must be tested locally, never committed as CI fixtures. A review-only report is barred from automatic routing, dispatch and completion; manual independent assessment remains available. Live provider accuracy and live completion acceptance remain distinct from software tests.

### Full live internal lifecycle (single reviewed case)

Run `npm run regression:lifecycle -- --help` for setup guidance. A bare command does not start a regression. Use a private reviewed manifest and a new local output file:

```powershell
npm.cmd run regression:lifecycle -- --case-file C:\private\lifecycle.json --output C:\private\lifecycle-plan.json
```

The plan checks local paths and evidence without API calls and intentionally exits nonzero (PLAN_ONLY/BLOCKED). The manifest contains confirmDemoOnly, approvedImageTransfer, approvalReference, reporterEmail, workerEmail, either locationId or an exact active registered building name (building), description, before, after, expectedCompletion (COMPLETED or REWORK_REQUIRED), waitSeconds (30–600), and optional simulateDemoReadiness. Set approval booleans only with actual authorization. Before/after are distinct original image paths relative to the manifest. Dedicated regression identities and reviewed exact scope must match the active demo bootstrap policy. Simulated readiness is optional, isolated and not physical readiness.

For the authorized live test, use a DIFFERENT new output file, securely set SEEFIX_REGRESSION_ADMIN_PASSWORD (or SEEFIX_REGRESSION_PASSWORD) and SEEFIX_DEMO_PASSWORD locally, then:

```powershell
npm.cmd run regression:lifecycle -- --case-file C:\private\lifecycle.json --output C:\private\lifecycle-result.json --execute-demo --approved-image-transfer
```

The consolidated `regression:full` config also accepts lifecycleManifest and approveLifecycleExecution:true, in addition to approvedImageTransfer:true and apiEnv. Its separate live-lifecycle stage is disabled by default, requires successful preceding enabled stages, and writes lifecycle.json in the new output folder. If both scoped and lifecycle stages are enabled, use distinct reviewed records and allow sufficient policy lifetime. No global activation, fabricated detector results, physical repair or actual institutional readiness is certified. Retain the run-owned journal when blocked; never blindly rerun partial mutations.


### Existing records and reference prerequisites
The read-only release inventory now reports active buildings, facility locations, skills, categories lacking an active lead skill, stored image checks and unrevoked historical references. It also summarizes stored report-processing latency by prompt revision and image count, comparable reviewer agreement, and completed orders by route and completion assessment state. These are retrospective observations, not independent ground truth, controlled concurrency results or autonomous completion certification. Missing location rows do not block a lifecycle demo when an exact active registered building name is supplied instead; the runner validates it before any image transfer and verifies the persisted building with a null location ID. No floor, room, geometry, skill, policy or evidence is invented. All authenticity, scope, worker and safety gates remain mandatory.
