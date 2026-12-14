import { administrativeExternalPreview } from "./automation-external-dispatch.js";
import { qualifiedCoordinatorRecommendation } from "./coordinator-matching.js";
import { validAdministrativeClearance } from "./administrative-internal-readiness.js";
import { getHybridPlan } from "./automation-hybrid-dispatch.js";
import { recommendDispatch,recommendEarliestInternalDispatch,recommendInternalLead } from "./automation-dispatch-matcher.js";
import { ApiError } from "../errors.js";
import {isTestReport,testReportIdentity,isTestAccount} from "./automation-test-scope.js";
import {hasReviewMarker} from "./image-quality.js";

// Read current database evidence, not caller/LLM assertions. All callers use a
// transaction; this is advisory and does not reserve capacity.
export async function dispatchPreview(client,id,{schedule=false,now=new Date(),assignmentOnly=false}={}) {
  const order = (await client.query(`SELECT w.*, rv."Status" AS "ReviewStatus",rv."Decision" AS "ReviewDecision",to_jsonb(r)->>'Notes' AS "ReportEvidenceNotes", COALESCE(to_jsonb(rv)->>'AgentPromptVersion'='administrative-internal-v1',false) AS "AdministrativeInternal",
    CASE WHEN rv."FinalUrgency" IN ('Low','Medium') AND r."AiRecommendedUrgency" IN ('Low','Medium') AND r."AiNeedsReview" IS FALSE
      AND r."RiskImmediateDanger" IS FALSE AND r."RiskElectricalExposure" IS FALSE
      AND r."RiskFireOrSmokeIndicator" IS FALSE AND r."RiskStructuralInstabilityIndicator" IS FALSE
      AND r."RiskActiveFlooding" IS FALSE AND r."RiskBlockedAccessOrExit" IS FALSE AND r."RiskPublicAccessExposure" IS FALSE
      THEN false ELSE true END AS "SafetyReviewRequired",
    po."ExecutionType" AS "OutcomeExecutionType",po."AssignedPartyName" AS "OutcomeParty",
    po."ResponsibleLeadUserId" AS "OutcomeLeadUserId",po."ResponsibleLeadName" AS "OutcomeLeadName",
    po."ResponsibleLeadEmail" AS "OutcomeLeadEmail",ph."Status" AS "OutcomeHandoffStatus",
    u."Role" AS "OutcomeLeadRole",u."IsActive" AS "OutcomeLeadActive"
    FROM dbo."WorkOrders" w JOIN dbo."MaintenanceReviews" rv ON rv."Id"=w."MaintenanceReviewId"
    JOIN dbo."Reports" r ON r."Id"=w."ReportId"
    LEFT JOIN dbo."ProcurementOutcomes" po ON po."Id"=w."ProcurementOutcomeId" AND po."MaintenanceRequestId"=w."MaintenanceRequestId"
    LEFT JOIN dbo."ProcurementHandoffs" ph ON ph."Id"=po."ProcurementHandoffId" AND ph."MaintenanceReviewId"=w."MaintenanceReviewId"
    LEFT JOIN dbo."Users" u ON u."Id"=po."ResponsibleLeadUserId"
    WHERE w."Id"=$1`,[id])).rows[0];
  if(!order) throw new ApiError(404,"Work Order was not found.","WORK_ORDER_NOT_FOUND");
  if(hasReviewMarker(order.ReportEvidenceNotes))return {action:"HUMAN_REVIEW",reason:"Report contains explicitly unverified evidence; independent human dispatch only.",executionAllowed:false};
  // External coordination follows the approved Procurement outcome, not an internal repair-readiness form.
  if(order.RouteType==="PROCUREMENT"&&["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(order.ExecutionType)){
   const simpleExternal=await administrativeExternalPreview(client,order);
   if(simpleExternal)return simpleExternal;
  }
  const leadOnly=assignmentOnly&&order.RouteType==="INTERNAL"&&order.ExecutionType==="INTERNAL";
  const ready=leadOnly?null:(await client.query(`SELECT d.* FROM dbo."DispatchReadiness" d
    JOIN dbo."Users" u ON u."Id"=d."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
    WHERE d."WorkOrderId"=$1 AND EXISTS (SELECT 1 FROM dbo."WorkOrders" w WHERE w."Id"=d."WorkOrderId" AND w."UpdatedAt"=d."WorkOrderUpdatedAt")`,[id])).rows[0];
  if(!leadOnly&&order.AdministrativeInternal===true){
   if(!validAdministrativeClearance(order,ready,now))return {action:"WAIT_DEPENDENCY",reason:"Internal maintenance selected; awaiting verified repair scope, plan and site clearance in dispatch readiness.",executionAllowed:false};
   order.SafetyReviewRequired=false;
  }
  const external=leadOnly?null:(await client.query(`SELECT e.*,u."Role" AS "CoordinatorRole",u."IsActive" AS "CoordinatorActive"
    FROM dbo."ExternalCoordination" e JOIN dbo."Users" u ON u."Id"=e."CoordinatorUserId"
    JOIN dbo."Users" v ON v."Id"=e."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
    WHERE e."WorkOrderId"=$1 AND EXISTS (SELECT 1 FROM dbo."WorkOrders" w WHERE w."Id"=e."WorkOrderId" AND w."UpdatedAt"=e."WorkOrderUpdatedAt")`,[id])).rows[0];
  const requirements=(await client.query(`SELECT m."SkillId",m."MinimumProficiencyLevel",m."IsRequired",m."IsLeadSkill",s."IsActive" AS "SkillActive"
    FROM dbo."MaintenanceRequestSkills" m LEFT JOIN dbo."Skills" s ON s."Id"=m."SkillId"
    WHERE m."MaintenanceRequestId"=$1`,[order.MaintenanceRequestId])).rows;
  // Exclude workers on ANY unfinished assignment, even where its schedule is missing.
  const leaveReady=(await client.query(`SELECT to_regclass('dbo."WorkerLeave"') IS NOT NULL AS ready`)).rows[0]?.ready;
  if(!leaveReady)return {action:"HUMAN_REVIEW",reason:"Final Automation leave/shift schema not installed; dispatch eligibility is not fully verified.",executionAllowed:false};
  const demoOrder=isTestReport(await testReportIdentity(client,order.ReportId));
  const workers=(await client.query(`SELECT u."Id",u."Role",u."IsActive",u."DepartmentOrTrade",u."Email",
    EXISTS (SELECT 1 FROM dbo."WorkOrders" w WHERE w."Id"<>$1 AND w."Status" NOT IN ('COMPLETED','CANCELLED')
      AND (w."ResponsibleLeadUserId"=u."Id" OR EXISTS (SELECT 1 FROM dbo."WorkOrderPeople" p WHERE p."WorkOrderId"=w."Id" AND p."UserId"=u."Id"))) AS "Busy",
    (SELECT count(*)::int FROM dbo."WorkOrders" w WHERE w."ResponsibleLeadUserId"=u."Id" AND w."Status" NOT IN ('COMPLETED','CANCELLED')) AS "ActiveCount",
    COALESCE((SELECT jsonb_agg(jsonb_build_object('SkillId',q."SkillId",'Proficiency',q."Proficiency",'ExpiresAt',q."ExpiresAt",'RevokedAt',q."RevokedAt"))
      FROM dbo."WorkerQualifications" q JOIN dbo."Skills" s ON s."Id"=q."SkillId" AND s."IsActive"
      JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
      WHERE q."UserId"=u."Id" AND q."RevokedAt" IS NULL AND q."ExpiresAt">now() AND ($2::boolean OR COALESCE(q."EvidenceReference",'') !~* '(demo[[:space:]_-]*only|regression[[:space:]_-]*test|simulated[[:space:]_-]*demo)')),'[]'::jsonb) AS skills,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('AvailableFrom',a."AvailableFrom",'AvailableUntil',a."AvailableUntil",'RevokedAt',a."RevokedAt"))
      FROM dbo."WorkerAvailability" a JOIN dbo."Users" v ON v."Id"=a."RecordedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE a."UserId"=u."Id" AND a."RevokedAt" IS NULL AND a."AvailableUntil">now()),'[]'::jsonb) AS availability
    ,COALESCE((SELECT jsonb_agg(jsonb_build_object('LeaveFrom',l."LeaveFrom",'LeaveUntil',l."LeaveUntil",'RevokedAt',l."RevokedAt"))
      FROM dbo."WorkerLeave" l WHERE l."UserId"=u."Id" AND l."RevokedAt" IS NULL AND l."LeaveUntil">now()),'[]'::jsonb) AS leave
    FROM dbo."Users" u WHERE u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR')`,[id,demoOrder])).rows.filter(u=>isTestAccount(u.Email)===demoOrder);
  if(leadOnly)return recommendInternalLead({order,requirements,workers,now});
  const hybrid=await getHybridPlan(client,id);
  const recommendation=(schedule?recommendEarliestInternalDispatch:recommendDispatch)({order,requirements,workers,readiness:ready,external,hybrid,now});
  if(["RECOMMEND_EXTERNAL","RECOMMEND_HYBRID"].includes(recommendation.action))return qualifiedCoordinatorRecommendation(client,order,recommendation,{now});
  return recommendation;
}
