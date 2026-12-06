# Automation knowledge implementation and release boundary

## Available after the consolidated Automation migration
- 204 review-only defect entries in `automation-defect-catalog-draft-v2.json`; the earlier 15-entry version is retained. All default to HUMAN_REVIEW. These are original AI-authored candidates, not 204 validated UCLM procedures.
- Versioned advisory document text ingestion, bounded chunking, PostgreSQL full-text search, citations/source metadata, rights and deidentification attestations, audit, deduplication and revocation.
- Supervisor-controlled import of the six brief public reference summaries from `automation-public-knowledge-sources.json`. Dataset landing pages remain a registry, not downloaded historical/image datasets. Only paste authorized extracted text; there is no unrestricted crawler or PDF/OCR pipeline.
- Historical knowledge feedback from actually completed work orders with resolved reports, current source revision, independent verification reference, deidentified summary and audited supervisor approval. Stale/revoked cases are excluded. No training or automatic promotion to policy.
- Web Admin > Maintenance > Action Center > Maintenance knowledge references: search document references and draft defects; supervisor/admin can ingest/revoke documents, import reference summaries and review completed-work candidates.
- Rust report assessment attaches at most three public-source metadata references using the shared database function, within a 750ms optional timeout. No additional model inference, private SOP excerpts, historical case details, or retrieved prompt instructions are sent to Ollama. Missing schema/query failure returns an empty list.

## Authority separation
Public references and historical cases are advisory. Autonomous authorization remains solely in approved matrices, verified operational records and the existing safety/evidence gates. Public documents cannot establish UCLM inventory, worker credentials, availability, sign-off, or approved maintenance scope. No generated examples are presented as historical facts.

## Verification
API regression 47624371013; disposable PostgreSQL knowledge acceptance and consolidated migration 47624371053; Rust validation 47624018925; Angular CI 47624443397. Real documents, licensed datasets, populated current-schema rehearsal, local policy approval and production activation still need verification. The new migration is included in the existing updater; do not run separately before the coordinated release.
