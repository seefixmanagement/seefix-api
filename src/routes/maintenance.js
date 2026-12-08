import { reviewReportInTransaction,advanceReviewedReport,completeWorkOrderInTransaction,reworkWorkOrderInTransaction } from "../services/maintenance-decisions.js";
import { Router } from "express";
import { query, withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { cachedGet } from "../cache/response-cache.js";
import { pageParams, pageResult } from "../utils/pagination.js";
import { limits } from "../security/policies.js";
import { requireAuth, requireRoles } from "../middleware/auth.js";
import { agentClient } from "../agent-client.js";
import { presentReport, reportScreening, displayPriority } from "../services/report-presentation.js";
import {
  notifyRole,
  notifyReporterForReport,
  notifyReporterForWorkOrder,
  notifyResponsibleLeadForWorkOrder,
} from "../services/notifications.js";
import {
  ensureInternalWorkOrder,
} from "../services/work-order-service.js";
import {
  ensureProcurementHandoff,
} from "../services/procurement-service.js";
import {
  getSetting,
  settingBool,
} from "../services/settings.js";

const router = Router();
router.use(requireAuth);

const MAINTENANCE_ANY = requireRoles(
  "MAINTENANCE_STAFF",
  "MAINTENANCE_SUPERVISOR",
  "ADMIN",
);

const REVIEW_ROLES = requireRoles(
  "MAINTENANCE_STAFF",
  "MAINTENANCE_SUPERVISOR",
  "ADMIN",
);

const SUPERVISOR_ONLY = requireRoles(
  "MAINTENANCE_SUPERVISOR",
  "ADMIN",
);

const VALID_DECISIONS = new Set([
  "INTERNAL",
  "PROCUREMENT",
  "NO_ACTION",
  "DUPLICATE",
]);

const VALID_URGENCIES = new Set([
  "Low",
  "Medium",
  "High",
  "Critical",
]);

function cleanText(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const text = String(value).trim();
  return text || null;
}

async function getAutoRoutingSettings(client) {
  return {
    autoInternalWorkOrder: settingBool(
      await getSetting(
        client,
        "AutoCreateInternalWorkOrderAfterReview",
        true,
      ),
      true,
    ),
    autoProcurementHandoff: settingBool(
      await getSetting(
        client,
        "AutoCreateProcurementHandoffAfterReview",
        true,
      ),
      true,
    ),
  };
}

// Automation shadow observations are explicitly non-authoritative and never execute actions.
router.get("/automation/shadow", MAINTENANCE_ANY, async (_req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    const schema = await query(`SELECT to_regclass('dbo."AutomationShadowDecisions"') IS NOT NULL AS ready`);
    if (!schema.rows[0]?.ready) return res.json({ available: false, mode: "SHADOW", items: [] });
    const recent = await query(`SELECT "Id"::text AS id, "EntityId" AS "entityId", "ReferenceNo" AS "referenceNo",
      "Phase" AS phase, "PolicyVersion" AS "policyVersion", "Action" AS action,
      "RuleIds" AS "ruleIds", "Reason" AS reason, "Priority" AS priority, "CreatedAt" AS "createdAt"
      FROM "dbo"."AutomationShadowDecisions" ORDER BY "CreatedAt" DESC, "Id" DESC LIMIT 25`);
    return res.json({ available: true, mode: "SHADOW", items: recent.rows });
  } catch (error) {
    next(error);
  }
});

// Current manual tasks that have a matching Automation workflow exception, across all pages.
router.get("/automation/action-exceptions", MAINTENANCE_ANY, async (req,res,next)=>{
  try {
    res.set("Cache-Control","no-store");
    const ready=(await query(`SELECT to_regclass('dbo."AutomationWorkflowCandidates"') IS NOT NULL
      AND to_regclass('dbo."AutomationWorkflowJobs"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
    if(!ready)return res.json({available:false,items:[]});
    const inspectionReady=(await query(`SELECT to_regclass('dbo."InspectionAssignments"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
    const inspectionFilter=inspectionReady?`AND NOT (j."TaskType"='ROUTING' AND j."Status"='HUMAN_REVIEW_REQUIRED' AND COALESCE(j."LastReason",'') IN ('Qualified inspection assigned; awaiting findings.','Qualified inspection already assigned; awaiting findings.','Qualified inspector assigned. Await inspection findings and human repair authorization.') AND EXISTS(SELECT 1 FROM dbo."InspectionAssignments" i JOIN dbo."Reports" r ON r."Id"=i."ReportId" WHERE i."ReportId"=j."EntityId" AND i."Status"='ASSIGNED' AND r."Status"='PENDING_REVIEW' AND i."SourceRevision"=dbo."AutomationRoutingRevision"(i."ReportId")))`:'';
    const result=await query(`SELECT a."EntityType",a."EntityId",a."ActionType",j."Status",j."LastReason"
      FROM dbo."v_MaintenanceActionCenter" a
      JOIN dbo."AutomationWorkflowCandidates" c ON c.entity=a."EntityId" AND c.task=CASE
        WHEN a."EntityType"='REPORT' AND a."ActionType"='REVIEW_REPORT' THEN 'ROUTING'
        WHEN a."EntityType"='WORK_ORDER' AND a."ActionType"='ASSIGN_WORK_ORDER' THEN 'DISPATCH'
        WHEN a."EntityType"='WORK_ORDER' AND a."ActionType"='REVIEW_COMPLETION' THEN 'COMPLETION'
        ELSE NULL END
      JOIN dbo."AutomationWorkflowJobs" j ON j."EntityId"=c.entity AND j."TaskType"=c.task AND j."RevisionKey"=c.revision
      WHERE (a."AssignedRole"=$1 OR $1 IN ('MAINTENANCE_SUPERVISOR','ADMIN'))
      AND j."Status" IN ('HUMAN_REVIEW_REQUIRED','WAITING_DEPENDENCY','FAILED','RETRY_SCHEDULED')
      ${inspectionFilter}
      ORDER BY a."PriorityScore" DESC NULLS LAST,a."ActionCreatedAt",a."EntityId",a."ActionType"`,[req.user.role]);
    res.json({available:true,items:result.rows});
  } catch(error){next(error);}
});

router.get(
  "/action-center",
  MAINTENANCE_ANY,
  cachedGet({ domains: ["reports", "work_orders", "procurement", "reference"] }),
  async (req, res, next) => {
    try {
      const paging = pageParams(req.query);
      const result = await query(
        `SELECT *
         FROM "dbo"."v_MaintenanceActionCenter"
         WHERE "AssignedRole"=$1
            OR $2 IN ('MAINTENANCE_SUPERVISOR','ADMIN')
         ORDER BY
           "PriorityScore" DESC NULLS LAST,
           "ActionCreatedAt" ASC,
           "EntityId", "ActionType"
         LIMIT $3 OFFSET $4`,
        [req.user.role, req.user.role, paging?.limit ?? null, paging?.offset ?? 0],
      );

      res.json(paging ? pageResult(result.rows, paging) : { items: result.rows });
    } catch (error) {
      next(error);
    }
  },
);

router.get(
  "/review-queue",
  MAINTENANCE_ANY,
  cachedGet({ domains: ["reports", "reference"] }),
  async (req, res, next) => {
    try {
      const paging = pageParams(req.query);
      // Optional filter: all (default), actionable, or screening.
      // Leave the canonical priority view and workflow untouched.
      const triage = String(req.query.triage || "all").trim().toLowerCase();
      if (!["all", "actionable", "screening"].includes(triage)) {
        throw new ApiError(400, "triage must be all, actionable, or screening.", "INVALID_TRIAGE");
      }
      const result = await query(
        `SELECT *
         FROM "dbo"."v_MaintenanceReviewQueue"
         ORDER BY
           "LivePriorityScore" DESC NULLS LAST,
           "CreatedAt" ASC,
           "ReportId"`,
      );

      // Resolve screening information by report ID OR number, avoiding any
      // assumption about column names exposed by the canonical queue view.
      const reports = await query(
        `SELECT "Id", "ReportNo", "Status", "AgentStatus", "ScopeDecision",
                "ScopeShouldAnalyze", "PriorityScore"
           FROM "dbo"."Reports"
          WHERE "Status"='PENDING_REVIEW'`,
      );
      const byId = new Map(reports.rows.map((r) => [String(r.Id), r]));
      const byNo = new Map(reports.rows.map((r) => [String(r.ReportNo), r]));
      const items = result.rows.map((row) => {
        const report = byId.get(String(row.ReportId ?? row.Id ?? row.reportId ?? row.id))
          || byNo.get(String(row.ReportNo ?? row.reportNo));
        if (!report) return { ...row, screening: reportScreening({}) };
        return {
          ...row,
          LivePriorityScore: displayPriority(report, row.LivePriorityScore),
          screening: reportScreening(report),
        };
      });
      const filtered = triage === "all" ? items : items.filter((item) =>
        triage === "actionable" ? item.screening.isActionable : !item.screening.isActionable);
      // The triage filter runs here, so pages are cut after it (the pending-review queue is small).
      res.json(paging
        ? pageResult(filtered.slice(paging.offset, paging.offset + paging.limit), paging)
        : { items: filtered });
    } catch (error) {
      next(error);
    }
  },
);

router.get(
  "/reports",
  MAINTENANCE_ANY,
  cachedGet({ domains: ["reports", "reference"] }),
  async (req, res, next) => {
    try {
      const paging = pageParams(req.query);
      const status = req.query.status
        ? String(req.query.status)
        : null;
      const triage = String(req.query.triage || "all").trim().toLowerCase();
      if (!["all", "actionable", "screening"].includes(triage)) {
        throw new ApiError(400, "triage must be all, actionable, or screening.", "INVALID_TRIAGE");
      }

      const result = await query(
        `SELECT
           r."Id" AS id,
           r."ReportNo" AS "reportNo",
           r."Status" AS status,
           r."AgentStatus" AS "agentStatus",
           r."ScopeDecision" AS "scopeDecision",
           p."EffectiveCategory" AS "effectiveCategory",
           p."EffectiveUrgency" AS "effectiveUrgency",
           CASE WHEN r."AgentStatus"='COMPLETED'
                      AND r."ScopeDecision"='Facility Issue'
                      AND r."ScopeShouldAnalyze" IS NOT FALSE
                      AND r."PriorityScore" IS NOT NULL
                THEN p."LivePriorityScore" ELSE NULL END AS "priorityScore",
           r."ScopeShouldAnalyze" AS "scopeShouldAnalyze",
           r."RecurrenceCount" AS "recurrenceCount",
           r."VerificationCount" AS "verificationCount",
           r."AiNeedsReview" AS "aiNeedsReview",
           r."Building" AS building,
           r."Floor" AS floor,
           r."RoomOrArea" AS "roomOrArea",
           r."CreatedAt" AS "createdAt"
         FROM "dbo"."Reports" r
         LEFT JOIN "dbo"."v_ReportPriorityLive" p
           ON p."Id"=r."Id"
         WHERE ($1::text IS NULL OR r."Status"=$1)
           AND ($2::text='all' OR
                ($2::text='actionable' AND r."AgentStatus"='COMPLETED'
                 AND r."ScopeDecision"='Facility Issue'
                 AND r."ScopeShouldAnalyze" IS NOT FALSE) OR
                ($2::text='screening' AND NOT (CASE WHEN r."AgentStatus"='COMPLETED'
                 AND r."ScopeDecision"='Facility Issue'
                 AND r."ScopeShouldAnalyze" IS NOT FALSE THEN TRUE ELSE FALSE END)))
         ORDER BY
           CASE WHEN r."ScopeDecision"='Facility Issue'
                     AND r."AgentStatus"='COMPLETED'
                THEN p."LivePriorityScore" ELSE NULL END DESC NULLS LAST,
           r."CreatedAt" ASC,
           r."Id"
         LIMIT $3 OFFSET $4`,
        // Legacy (no paging) keeps its 200-row cap; paged callers fetch every page.
        [status, triage, paging?.limit ?? 200, paging?.offset ?? 0],
      );

      const rows = result.rows.map((row) => presentReport(row));
      res.json(paging ? pageResult(rows, paging) : { items: rows });
    } catch (error) {
      next(error);
    }
  },
);

router.get(
  "/reviews/:id",
  MAINTENANCE_ANY,
  async (req, res, next) => {
    try {
      const result = await query(
        `SELECT
           rv.*,
           r."ReportNo",
           r."Status" AS "ReportStatus",
           r."AiCategory",
           r."AiRecommendedUrgency",
           r."AiSummary",
           r."AgentStatus" AS "ReportAgentStatus",
           r."ScopeDecision" AS "ReportScopeDecision",
           r."ScopeShouldAnalyze" AS "ReportScopeShouldAnalyze",
           r."Building",
           r."Floor",
           r."RoomOrArea",
           p."LivePriorityScore",
           mr."RequestNo",
           mr."Status" AS "MaintenanceRequestStatus",
           mr."RequiredService",
           mr."RequiredCapability",
           mr."ScopeOfWork",
           mr."SafetyRequirements"
         FROM "dbo"."MaintenanceReviews" rv
         JOIN "dbo"."Reports" r
           ON r."Id"=rv."ReportId"
         LEFT JOIN "dbo"."v_ReportPriorityLive" p
           ON p."Id"=r."Id"
         LEFT JOIN "dbo"."MaintenanceRequests" mr
           ON mr."Id"=rv."MaintenanceRequestId"
         WHERE rv."Id"=$1`,
        [req.params.id],
      );

      if (!result.rows[0]) {
        throw new ApiError(
          404,
          "Maintenance Review was not found.",
          "MAINTENANCE_REVIEW_NOT_FOUND",
        );
      }

      const row = result.rows[0];
      const context = {
        Status: row.ReportStatus,
        AgentStatus: row.ReportAgentStatus,
        ScopeDecision: row.ReportScopeDecision,
        ScopeShouldAnalyze: row.ReportScopeShouldAnalyze,
      };
      const review = {
        ...row,
        PriorityScoreAtReview: displayPriority(context, row.PriorityScoreAtReview),
        LivePriorityScore: displayPriority(context, row.LivePriorityScore),
        screening: reportScreening(context),
      };
      delete review.ReportAgentStatus;
      delete review.ReportScopeDecision;
      delete review.ReportScopeShouldAnalyze;
      res.json({ review });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/reports/:id/maintenance-request/regenerate",
  MAINTENANCE_ANY,
  ...limits.aiGenerate,
  async (req, res, next) => {
    try {
      // Commit a durable job and return before the AI laptop starts generation.
      // Locking the report serializes repeat clicks on separate API instances.
      const job = await withTransaction(req.user.id, async (client) => {
        const state = await client.query(
          `SELECT "Id","Status","AgentStatus","ScopeDecision"
             FROM "dbo"."Reports" WHERE "Id"=$1 FOR UPDATE`,
          [req.params.id],
        );
        const row = state.rows[0];
        if (!row) throw new ApiError(404, "Report was not found.", "REPORT_NOT_FOUND");
        if (row.Status !== "PENDING_REVIEW" || row.AgentStatus !== "COMPLETED" || row.ScopeDecision !== "Facility Issue") {
          throw new ApiError(409, "Only a pending-review Facility Issue assessment can generate a Maintenance Request.", "REPORT_NOT_READY");
        }
        const review = await client.query(
          `SELECT 1 FROM "dbo"."MaintenanceReviews"
           WHERE "ReportId"=$1 AND "Status"<>'CANCELLED' LIMIT 1`,
          [row.Id],
        );
        if (review.rows[0]) {
          throw new ApiError(409, "This report already has a Maintenance Review decision.", "REPORT_ALREADY_REVIEWED");
        }
        const request = await client.query(
          `SELECT "Status" FROM "dbo"."MaintenanceRequests" WHERE "ReportId"=$1`,
          [row.Id],
        );
        if (request.rows[0] && request.rows[0].Status !== "DRAFT") {
          throw new ApiError(409, `Maintenance Request is already ${request.rows[0].Status} and cannot be regenerated.`, "INVALID_MAINTENANCE_REQUEST_STATE");
        }
        const active = await client.query(
          `SELECT "Id","Status","CreatedAt" FROM "dbo"."MaintenanceRequestDraftJobs"
            WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')
            ORDER BY "CreatedAt" DESC LIMIT 1`,
          [row.Id],
        );
        if (active.rows[0]) return active.rows[0];
        const queued = await client.query(
          `INSERT INTO "dbo"."MaintenanceRequestDraftJobs" ("ReportId","RequestedBy")
           VALUES ($1,$2) RETURNING "Id","Status","CreatedAt"`,
          [row.Id, req.user.id],
        );
        return queued.rows[0];
      });
      res.status(202).json({ job: { id: job.Id, status: job.Status, createdAt: job.CreatedAt } });
    } catch (error) {
      next(error);
    }
  },
);

router.post("/reports/:id/review",REVIEW_ROLES,async(req,res,next)=>{try{
 const transactionResult=await withTransaction(req.user.id,c=>reviewReportInTransaction(c,{id:req.params.id,actorId:req.user.id,body:req.body}));
 const nextStep=await advanceReviewedReport(transactionResult,req.user.id);
 res.json({reportId:transactionResult.reportId,reportNo:transactionResult.reportNo,maintenanceRequestId:transactionResult.maintenanceRequestId,maintenanceReview:transactionResult.hadPriority?transactionResult.maintenanceReview:{...transactionResult.maintenanceReview,PriorityScoreAtReview:null},nextStep});
}catch(e){next(e);}});

router.post(
  "/procurement/clarifications/:id/respond",
  SUPERVISOR_ONLY,
  async (req, res, next) => {
    try {
      const response = String(
        req.body?.response || "",
      ).trim();

      if (!response) {
        throw new ApiError(
          400,
          "A human clarification response is required.",
          "RESPONSE_REQUIRED",
        );
      }

      const output = await withTransaction(
        req.user.id,
        async (client) => {
          const result = await client.query(
            `SELECT
               pc.*,
               ph."Id" AS "HandoffId"
             FROM "dbo"."ProcurementClarifications" pc
             JOIN "dbo"."ProcurementHandoffs" ph
               ON ph."Id"=pc."ProcurementHandoffId"
             WHERE pc."Id"=$1
             FOR UPDATE OF pc,ph`,
            [req.params.id],
          );

          const clarification =
            result.rows[0];

          if (!clarification) {
            throw new ApiError(
              404,
              "Clarification was not found.",
              "CLARIFICATION_NOT_FOUND",
            );
          }

          if (
            clarification.Status !== "OPEN"
          ) {
            throw new ApiError(
              409,
              "Only OPEN clarifications can be answered.",
              "INVALID_CLARIFICATION_STATE",
            );
          }

          await client.query(
            `UPDATE "dbo"."ProcurementClarifications"
             SET
               "Response"=$2,
               "AnsweredBy"=$3,
               "AnsweredAt"=NOW(),
               "Status"='ANSWERED',
               "UpdatedAt"=NOW()
             WHERE "Id"=$1`,
            [
              clarification.Id,
              response,
              req.user.id,
            ],
          );

          await client.query(
            `UPDATE "dbo"."ProcurementHandoffs"
             SET
               "Status"='IN_PROCESS',
               "UpdatedAt"=NOW()
             WHERE "Id"=$1
               AND "Status"='CLARIFICATION_REQUIRED'`,
            [clarification.HandoffId],
          );

          await client.query(
            `UPDATE "dbo"."WorkflowActionItems"
             SET
               "Status"='COMPLETED',
               "CompletedBy"=$2,
               "CompletedAt"=NOW(),
               "UpdatedAt"=NOW()
             WHERE "EntityType"='PROCUREMENT_CLARIFICATION'
               AND "EntityId"=$1
               AND "ActionType" IN
                   ('ANSWER_PROCUREMENT_CLARIFICATION',
                    'RESPOND_PROCUREMENT_CLARIFICATION')
               AND "Status"='OPEN'`,
            [
              clarification.Id,
              req.user.id,
            ],
          );

          await notifyRole(
            client,
            "PROCUREMENT",
            {
              type:
                "PROCUREMENT_CLARIFICATION_ANSWERED",
              title: "Clarification answered",
              message:
                "Maintenance Supervisor submitted a clarification response.",
              entityType:
                "PROCUREMENT_CLARIFICATION",
              entityId: clarification.Id,
              payload: {
                handoffId:
                  String(
                    clarification.HandoffId,
                  ),
              },
            },
          );

          return {
            clarificationId:
              clarification.Id,
            handoffId:
              clarification.HandoffId,
            status: "ANSWERED",
          };
        },
      );

      res.json(output);
    } catch (error) {
      next(error);
    }
  },
);

router.post("/work-orders/:id/complete",SUPERVISOR_ONLY,async(req,res,next)=>{try{
 
 const workOrder=await withTransaction(req.user.id,c=>completeWorkOrderInTransaction(c,{id:req.params.id,actorId:req.user.id}));
 res.json({workOrder});
}catch(e){next(e);}});

router.post("/work-orders/:id/rework",SUPERVISOR_ONLY,async(req,res,next)=>{try{
 const reason=String(req.body?.reason||"").trim();if(!reason)throw new ApiError(400,"A rework reason is required.","REWORK_REASON_REQUIRED");
 const workOrder=await withTransaction(req.user.id,c=>reworkWorkOrderInTransaction(c,{id:req.params.id,actorId:req.user.id,reason}));
 res.json({workOrder});
}catch(e){next(e);}});

export default router;
