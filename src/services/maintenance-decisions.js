import { withTransaction } from "../database.js";
import { activeInspectionForReport } from "./qualified-inspection.js";
import { ApiError } from "../errors.js";
import { notifyReporterForReport,notifyReporterForWorkOrder,notifyResponsibleLeadForWorkOrder } from "./notifications.js";
import { ensureInternalWorkOrder } from "./work-order-service.js";
import { ensureProcurementHandoff } from "./procurement-service.js";
import { getSetting,settingBool } from "./settings.js";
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


export async function reviewReportInTransaction(client,{id,actorId,body}){
 await client.query("SELECT pg_advisory_xact_lock(83731006)");
      const decision = String(
        body?.decision || "",
      )
        .trim()
        .toUpperCase();

      if (!VALID_DECISIONS.has(decision)) {
        throw new ApiError(
          400,
          "decision must be INTERNAL, PROCUREMENT, NO_ACTION, or DUPLICATE.",
          "INVALID_REVIEW_DECISION",
        );
      }

      const decisionReason = cleanText(
        body?.decisionReason,
      );

      if (
        ["NO_ACTION", "DUPLICATE"].includes(decision) &&
        !decisionReason
      ) {
        throw new ApiError(
          400,
          "decisionReason is required for NO_ACTION or DUPLICATE.",
          "DECISION_REASON_REQUIRED",
        );
      }



          const reportResult = await client.query(
            `SELECT *
             FROM "dbo"."Reports"
             WHERE "Id"=$1
             FOR UPDATE`,
            [id],
          );

          const report = reportResult.rows[0];

          if (!report) {
            throw new ApiError(
              404,
              "Report was not found.",
              "REPORT_NOT_FOUND",
            );
          }

          if (report.AgentStatus !== "COMPLETED") {
            throw new ApiError(
              409,
              "The Agent assessment must be completed before Maintenance Review.",
              "REPORT_NOT_READY",
            );
          }

          const actionableDecision =
            decision === "INTERNAL" ||
            decision === "PROCUREMENT";

          if (
            actionableDecision &&
            report.ScopeDecision !== "Facility Issue"
          ) {
            throw new ApiError(
              409,
              "Only a Facility Issue can be routed to INTERNAL maintenance or PROCUREMENT.",
              "REPORT_NOT_ACTIONABLE",
            );
          }

          if (report.Status !== "PENDING_REVIEW") {
            const existingReviewResult =
              await client.query(
                `SELECT *
                 FROM "dbo"."MaintenanceReviews"
                 WHERE "ReportId"=$1`,
                [report.Id],
              );

            const existingReview =
              existingReviewResult.rows[0] || null;

            if (
              existingReview?.Status === "COMPLETED" &&
              existingReview.Decision === decision
            ) {
              const settings =
                await getAutoRoutingSettings(client);

              return {
                reportId: report.Id,
                reportNo: report.ReportNo,
                hadPriority: report.AgentStatus === "COMPLETED" &&
                  report.ScopeDecision === "Facility Issue" && report.PriorityScore != null,
                maintenanceRequestId:
                  existingReview.MaintenanceRequestId || null,
                maintenanceReview: existingReview,
                decision,
                autoRoutingSettings: settings,
                replay: true,
              };
            }

            throw new ApiError(
              409,
              `Report is already in ${report.Status} state.`,
              "INVALID_REPORT_STATE",
            );
          }

          if(await activeInspectionForReport(client,report.Id)) throw new ApiError(409,"An assigned inspection must be submitted or cancelled by a supervisor before maintenance review.","INSPECTION_PENDING");
          const requestResult = await client.query(
            `SELECT *
             FROM "dbo"."MaintenanceRequests"
             WHERE "ReportId"=$1
             FOR UPDATE`,
            [report.Id],
          );

          const maintenanceRequest =
            requestResult.rows[0] || null;

          if (
            ["INTERNAL", "PROCUREMENT"].includes(
              decision,
            )
          ) {
            if (!maintenanceRequest) {
              throw new ApiError(
                409,
                "The Agent has not prepared a Maintenance Request draft yet.",
                "MAINTENANCE_REQUEST_NOT_READY",
              );
            }

            if (
              maintenanceRequest.Status !== "DRAFT"
            ) {
              throw new ApiError(
                409,
                `Maintenance Request is already ${maintenanceRequest.Status}.`,
                "INVALID_MAINTENANCE_REQUEST_STATE",
              );
            }
          }

          const finalCategory =
            cleanText(body?.finalCategory) ||
            report.AiCategory;

          const finalUrgency =
            cleanText(body?.finalUrgency) ||
            report.AiRecommendedUrgency;

          let categoryRef = null;
          let overrideReason =
            cleanText(body?.overrideReason);

          if (
            ["INTERNAL", "PROCUREMENT"].includes(
              decision,
            )
          ) {
            const categoryResult =
              await client.query(
                `SELECT *
                 FROM "dbo"."DamageCategories"
                 WHERE "Name"=$1
                   AND "IsActive"=TRUE`,
                [finalCategory],
              );

            categoryRef =
              categoryResult.rows[0];

            if (!categoryRef) {
              throw new ApiError(
                400,
                "finalCategory is not an active SEEFIX category.",
                "INVALID_CATEGORY",
              );
            }

            if (
              !VALID_URGENCIES.has(finalUrgency)
            ) {
              throw new ApiError(
                400,
                "finalUrgency is invalid.",
                "INVALID_URGENCY",
              );
            }

            const override =
              finalCategory !== report.AiCategory ||
              finalUrgency !==
                report.AiRecommendedUrgency;

            if (override && !overrideReason) {
              throw new ApiError(
                400,
                "overrideReason is required when category or urgency is changed.",
                "OVERRIDE_REASON_REQUIRED",
              );
            }

            if (!override) {
              overrideReason = null;
            }

            const bodyMap = {
              requiredService: "RequiredService",
              requiredCapability:
                "RequiredCapability",
              scopeOfWork: "ScopeOfWork",
              safetyRequirements:
                "SafetyRequirements",
              preliminaryMaterialsNotes:
                "PreliminaryMaterialsNotes",
              estimatedLaborHoursMin:
                "EstimatedLaborHoursMin",
              estimatedLaborHoursMax:
                "EstimatedLaborHoursMax",
              estimatedManpowerMin:
                "EstimatedManpowerMin",
              estimatedManpowerMax:
                "EstimatedManpowerMax",
              estimatedDurationDaysMin:
                "EstimatedDurationDaysMin",
              estimatedDurationDaysMax:
                "EstimatedDurationDaysMax",
              targetStartAt: "TargetStartAt",
              desiredCompletionAt:
                "DesiredCompletionAt",
            };

            const sets = [
              `"EffectiveCategory"=$2`,
              `"EffectiveUrgency"=$3`,
            ];

            const values = [
              maintenanceRequest.Id,
              finalCategory,
              finalUrgency,
            ];

            let parameterIndex = 4;

            for (
              const [bodyKey, column]
              of Object.entries(bodyMap)
            ) {
              if (
                Object.prototype.hasOwnProperty.call(
                  body || {},
                  bodyKey,
                )
              ) {
                sets.push(
                  `"${column}"=$${parameterIndex++}`,
                );
                values.push(
                  body[bodyKey] ?? null,
                );
              }
            }

            if (
              finalCategory !== report.AiCategory
            ) {
              if (
                !Object.prototype.hasOwnProperty.call(
                  body || {},
                  "requiredService",
                ) &&
                categoryRef.DefaultRequiredService
              ) {
                sets.push(
                  `"RequiredService"=$${parameterIndex++}`,
                );
                values.push(
                  categoryRef.DefaultRequiredService,
                );
              }

              if (
                !Object.prototype.hasOwnProperty.call(
                  body || {},
                  "requiredCapability",
                ) &&
                categoryRef.DefaultRequiredCapability
              ) {
                sets.push(
                  `"RequiredCapability"=$${parameterIndex++}`,
                );
                values.push(
                  categoryRef.DefaultRequiredCapability,
                );
              }
            }

            await client.query(
              `UPDATE "dbo"."MaintenanceRequests"
               SET ${sets.join(",")},
                   "UpdatedAt"=NOW()
               WHERE "Id"=$1`,
              values,
            );

            if (
              finalCategory !== report.AiCategory
            ) {
              await client.query(
                `DELETE FROM "dbo"."MaintenanceRequestSkills"
                 WHERE "MaintenanceRequestId"=$1`,
                [maintenanceRequest.Id],
              );

              await client.query(
                `INSERT INTO "dbo"."MaintenanceRequestSkills"
                   ("MaintenanceRequestId","SkillId",
                    "SkillName","MinimumProficiencyLevel",
                    "IsRequired","IsLeadSkill","Source","Notes")
                 SELECT
                   $1,
                   s."Id",
                   s."Name",
                   csr."MinimumProficiencyLevel",
                   csr."IsRequired",
                   csr."IsLeadSkill",
                   'CATEGORY_REFERENCE',
                   csr."Notes"
                 FROM "dbo"."CategorySkillRequirements" csr
                 JOIN "dbo"."Skills" s
                   ON s."Id"=csr."SkillId"
                 WHERE csr."CategoryId"=$2
                   AND s."IsActive"=TRUE`,
                [
                  maintenanceRequest.Id,
                  categoryRef.Id,
                ],
              );

              await client.query(
                `DELETE FROM "dbo"."MaintenanceRequestMaterials"
                 WHERE "MaintenanceRequestId"=$1`,
                [maintenanceRequest.Id],
              );

              await client.query(
                `INSERT INTO "dbo"."MaintenanceRequestMaterials"
                   ("MaintenanceRequestId","MaterialId",
                    "MaterialName","Unit","QuantityMin",
                    "QuantityMax","IsPreliminary",
                    "Source","Notes")
                 SELECT
                   $1,
                   m."Id",
                   m."Name",
                   m."Unit",
                   cmr."DefaultQtyMin",
                   cmr."DefaultQtyMax",
                   TRUE,
                   'CATEGORY_REFERENCE',
                   cmr."Notes"
                 FROM "dbo"."CategoryMaterialReferences" cmr
                 JOIN "dbo"."Materials" m
                   ON m."Id"=cmr."MaterialId"
                 WHERE cmr."CategoryId"=$2
                   AND m."IsActive"=TRUE`,
                [
                  maintenanceRequest.Id,
                  categoryRef.Id,
                ],
              );
            }

            const snapshot =
              await client.query(
                `SELECT *
                 FROM "dbo"."MaintenanceRequests"
                 WHERE "Id"=$1`,
                [maintenanceRequest.Id],
              );

            const skills =
              await client.query(
                `SELECT *
                 FROM "dbo"."MaintenanceRequestSkills"
                 WHERE "MaintenanceRequestId"=$1`,
                [maintenanceRequest.Id],
              );

            const materials =
              await client.query(
                `SELECT *
                 FROM "dbo"."MaintenanceRequestMaterials"
                 WHERE "MaintenanceRequestId"=$1`,
                [maintenanceRequest.Id],
              );

            const revisionNumberResult =
              await client.query(
                `SELECT
                   COALESCE(MAX("RevisionNo"),0)+1
                     AS "NextRevisionNo"
                 FROM "dbo"."MaintenanceRequestRevisions"
                 WHERE "MaintenanceRequestId"=$1`,
                [maintenanceRequest.Id],
              );

            const revisionNo = Number(
              revisionNumberResult.rows[0]
                ?.NextRevisionNo || 1,
            );

            await client.query(
              `INSERT INTO "dbo"."MaintenanceRequestRevisions"
                 ("MaintenanceRequestId","RevisionNo",
                  "Reason","SnapshotJson","CreatedBy")
               VALUES ($1,$2,$3,$4::jsonb,$5)`,
              [
                maintenanceRequest.Id,
                revisionNo,
                `Maintenance Review: ${decision}`,
                JSON.stringify({
                  maintenanceRequest:
                    snapshot.rows[0],
                  skills: skills.rows,
                  materials: materials.rows,
                }),
                actorId,
              ],
            );

            await client.query(
              `UPDATE "dbo"."MaintenanceRequests"
               SET
                 "CurrentRevisionNo"=$2,
                 "LastRevisedAt"=NOW(),
                 "UpdatedAt"=NOW()
               WHERE "Id"=$1`,
              [
                maintenanceRequest.Id,
                revisionNo,
              ],
            );
          }

          if (decision === "DUPLICATE") {
            const duplicateReportId =
              cleanText(body?.duplicateReportId);

            if (!duplicateReportId) {
              throw new ApiError(
                400,
                "duplicateReportId is required when decision is DUPLICATE.",
                "DUPLICATE_REPORT_REQUIRED",
              );
            }

            if (
              String(duplicateReportId) ===
              String(report.Id)
            ) {
              throw new ApiError(
                400,
                "A report cannot be a duplicate of itself.",
                "INVALID_DUPLICATE_REPORT",
              );
            }

            const duplicateTarget =
              await client.query(
                `SELECT "Id"
                 FROM "dbo"."Reports"
                 WHERE "Id"=$1`,
                [duplicateReportId],
              );

            if (!duplicateTarget.rows[0]) {
              throw new ApiError(
                404,
                "duplicateReportId was not found.",
                "DUPLICATE_REPORT_NOT_FOUND",
              );
            }

            await client.query(
              `UPDATE "dbo"."Reports"
               SET "ParentReportId"=$2
               WHERE "Id"=$1`,
              [
                report.Id,
                duplicateReportId,
              ],
            );
          }

          const priorityResult =
            await client.query(
              `SELECT "LivePriorityScore"
               FROM "dbo"."v_ReportPriorityLive"
               WHERE "Id"=$1`,
              [report.Id],
            );

          const maintenanceRequestId =
            maintenanceRequest?.Id || null;

          const reviewResult =
            await client.query(
              `INSERT INTO "dbo"."MaintenanceReviews"
                 ("ReportId","MaintenanceRequestId",
                  "Status","Decision","FinalCategory",
                  "FinalUrgency","PriorityScoreAtReview",
                  "OverrideReason","DecisionReason","Notes",
                  "ReviewedBy","ReviewedAt")
               VALUES
                 ($1,$2,'COMPLETED',$3,$4,$5,$6,$7,$8,$9,$10,NOW())
               ON CONFLICT ("ReportId")
               DO UPDATE SET
                 "MaintenanceRequestId"=EXCLUDED."MaintenanceRequestId",
                 "Status"='COMPLETED',
                 "Decision"=EXCLUDED."Decision",
                 "FinalCategory"=EXCLUDED."FinalCategory",
                 "FinalUrgency"=EXCLUDED."FinalUrgency",
                 "PriorityScoreAtReview"=EXCLUDED."PriorityScoreAtReview",
                 "OverrideReason"=EXCLUDED."OverrideReason",
                 "DecisionReason"=EXCLUDED."DecisionReason",
                 "Notes"=EXCLUDED."Notes",
                 "ReviewedBy"=EXCLUDED."ReviewedBy",
                 "ReviewedAt"=EXCLUDED."ReviewedAt"
               RETURNING *`,
              [
                report.Id,
                maintenanceRequestId,
                decision,
                ["INTERNAL", "PROCUREMENT"].includes(
                  decision,
                )
                  ? finalCategory
                  : null,
                ["INTERNAL", "PROCUREMENT"].includes(
                  decision,
                )
                  ? finalUrgency
                  : null,
                priorityResult.rows[0]
                  ?.LivePriorityScore ?? null,
                overrideReason,
                decisionReason,
                cleanText(body?.notes),
                actorId,
              ],
            );

          const review = reviewResult.rows[0];

          await client.query(
            `UPDATE "dbo"."WorkflowActionItems"
             SET
               "Status"='COMPLETED',
               "CompletedBy"=$2,
               "CompletedAt"=NOW(),
               "UpdatedAt"=NOW()
             WHERE "EntityType"='REPORT'
               AND "EntityId"=$1
               AND "ActionType"='REVIEW_REPORT'
               AND "Status"='OPEN'`,
            [report.Id, actorId],
          );

          await notifyReporterForReport(
            client,
            report.Id,
            {
              type: "MAINTENANCE_REVIEW_COMPLETED",
              title: "Maintenance review completed",
              message:
                decision === "INTERNAL"
                  ? `${report.ReportNo} was approved for internal maintenance.`
                  : decision === "PROCUREMENT"
                    ? `${report.ReportNo} was routed to Procurement.`
                    : decision === "DUPLICATE"
                      ? `${report.ReportNo} was marked as a duplicate report.`
                      : `${report.ReportNo} was reviewed and no maintenance action was required.`,
              deduplicationKey:
                `report:${report.Id}:maintenance-review:${review.Id}`,
              createdAt: review.ReviewedAt,
              payload: {
                decision,
                finalCategory:
                  review.FinalCategory,
                finalUrgency:
                  review.FinalUrgency,
              },
            },
          );

          const settings =
            await getAutoRoutingSettings(client);

          return {
            reportId: report.Id,
            reportNo: report.ReportNo,
            hadPriority: report.AgentStatus === "COMPLETED" &&
              report.ScopeDecision === "Facility Issue" && report.PriorityScore != null,
            maintenanceRequestId,
            maintenanceReview: review,
            decision,
            autoRoutingSettings: settings,
          };
}
export async function advanceReviewedReport(transactionResult,actorId){
      let nextStep = {
        type: "NONE",
        automatic: false,
      };

      if (
        transactionResult.decision ===
          "INTERNAL" &&
        transactionResult.autoRoutingSettings
          .autoInternalWorkOrder
      ) {
        const workOrder =
          await ensureInternalWorkOrder(
            transactionResult.maintenanceReview.Id,
            actorId,
          );

        nextStep = {
          type: "WORK_ORDER",
          automatic: true,
          ...workOrder,
        };
      }

      if (
        transactionResult.decision ===
          "PROCUREMENT" &&
        transactionResult.autoRoutingSettings
          .autoProcurementHandoff
      ) {
        const procurement =
          await ensureProcurementHandoff(
            transactionResult.maintenanceRequestId,
            actorId,
          );

        nextStep = {
          type: "PROCUREMENT_HANDOFF",
          automatic: true,
          ...procurement,
        };
      }


return nextStep;
}

export async function completeWorkOrderInTransaction(client,{id,actorId,reason,automated=false}){
 await client.query("SELECT pg_advisory_xact_lock(83731006)");

            const result =
              await client.query(
                `SELECT *
                 FROM "dbo"."WorkOrders"
                 WHERE "Id"=$1
                 FOR UPDATE`,
                [id],
              );

            const row = result.rows[0];

            if (!row) {
              throw new ApiError(
                404,
                "Work Order was not found.",
                "WORK_ORDER_NOT_FOUND",
              );
            }

            if (
              row.Status !==
              "COMPLETION_SUBMITTED"
            ) {
              throw new ApiError(
                409,
                "Completion must be submitted before the Maintenance Supervisor can close the Work Order.",
                "INVALID_WORK_ORDER_STATE",
              );
            }

            const updated =
              await client.query(
                `UPDATE "dbo"."WorkOrders"
                 SET
                   "Status"='COMPLETED',
                   "CompletedBy"=$2,
                   "ResolvedAt"=NOW(),
                   "UpdatedAt"=NOW()
                 WHERE "Id"=$1
                 RETURNING *`,
                [row.Id, actorId],
              );

            const completed =
              updated.rows[0];

            await client.query(
              `UPDATE "dbo"."WorkflowActionItems"
               SET
                 "Status"='COMPLETED',
                 "CompletedBy"=$2,
                 "CompletedAt"=NOW(),
                 "UpdatedAt"=NOW()
               WHERE "EntityType"='WORK_ORDER'
                 AND "EntityId"=$1
                 AND "ActionType"='REVIEW_COMPLETION'
                 AND "Status"='OPEN'`,
              [row.Id, actorId],
            );

            await notifyReporterForWorkOrder(
              client,
              row.Id,
              {
                type: "REPORT_RESOLVED",
                title: "Report resolved",
                message:
                  `The maintenance work for ${completed.WorkOrderNo} was accepted ${automated?"by the approved automation policy":"by the Maintenance Supervisor"} and the report is resolved.`,
                deduplicationKey:
                  `report:${completed.ReportId}:resolved`,
                createdAt:
                  completed.ResolvedAt,
                payload: {
                  status: "RESOLVED",
                },
              },
            );

            await notifyResponsibleLeadForWorkOrder(
              client,
              row.Id,
              {
                type:
                  "WORK_ORDER_COMPLETED",
                title:
                  "Work Order completed",
                message:
                  `${completed.WorkOrderNo} was accepted and closed ${automated?"by the approved automation policy":"by the Maintenance Supervisor"}.`,
                deduplicationKey:
                  `work-order:${completed.Id}:completed`,
                createdAt:
                  completed.ResolvedAt,
                payload: {
                  status: "COMPLETED",
                },
              },
            );

            return completed;
}

export async function reworkWorkOrderInTransaction(client,{id,actorId,reason,automated=false}){
 await client.query("SELECT pg_advisory_xact_lock(83731006)");

            const result =
              await client.query(
                `SELECT *
                 FROM "dbo"."WorkOrders"
                 WHERE "Id"=$1
                 FOR UPDATE`,
                [id],
              );

            const row = result.rows[0];

            if (!row) {
              throw new ApiError(
                404,
                "Work Order was not found.",
                "WORK_ORDER_NOT_FOUND",
              );
            }

            if (
              row.Status !==
              "COMPLETION_SUBMITTED"
            ) {
              throw new ApiError(
                409,
                "Only submitted completion can be returned for rework.",
                "INVALID_WORK_ORDER_STATE",
              );
            }

            await client.query(
              `UPDATE "dbo"."WorkOrders"
               SET
                 "Status"='REWORK_REQUIRED',
                 "UpdatedAt"=NOW()
               WHERE "Id"=$1`,
              [row.Id],
            );

            const update =
              await client.query(
                `INSERT INTO "dbo"."WorkOrderUpdates"
                   ("WorkOrderId","UpdateType",
                    "StatusSnapshot","Message",
                    "CreatedBy")
                 VALUES
                   ($1,'STATUS','REWORK_REQUIRED',$2,$3)
                 RETURNING
                   "Id",
                   "CreatedAt"`,
                [
                  row.Id,
                  reason,
                  actorId,
                ],
              );

            await client.query(
              `UPDATE "dbo"."WorkflowActionItems"
               SET
                 "Status"='COMPLETED',
                 "CompletedBy"=$2,
                 "CompletedAt"=NOW(),
                 "UpdatedAt"=NOW()
               WHERE "EntityType"='WORK_ORDER'
                 AND "EntityId"=$1
                 AND "ActionType"='REVIEW_COMPLETION'
                 AND "Status"='OPEN'`,
              [row.Id, actorId],
            );

            const reworkAt =
              update.rows[0]?.CreatedAt ||
              new Date();

            await notifyReporterForWorkOrder(
              client,
              row.Id,
              {
                type:
                  "WORK_ORDER_REWORK_REQUIRED",
                title:
                  "Additional work required",
                message:
                  `${automated?"The approved automation policy":"The Maintenance Supervisor"} requested additional work for ${row.WorkOrderNo}.`,
                deduplicationKey:
                  `report:${row.ReportId}:rework:${row.Id}:${reworkAt.toISOString?.() || reworkAt}`,
                createdAt: reworkAt,
                payload: {
                  status:
                    "REWORK_REQUIRED",
                },
              },
            );

            await notifyResponsibleLeadForWorkOrder(
              client,
              row.Id,
              {
                type:
                  "WORK_ORDER_REWORK_REQUIRED",
                title: "Rework required",
                message:
                  `${row.WorkOrderNo} requires additional work: ${reason}`,
                deduplicationKey:
                  `work-order:${row.Id}:rework:${reworkAt.toISOString?.() || reworkAt}`,
                createdAt: reworkAt,
                payload: {
                  status:
                    "REWORK_REQUIRED",
                  reason,
                },
              },
            );

            return {
              ...row,
              Status:
                "REWORK_REQUIRED",
            };
}
