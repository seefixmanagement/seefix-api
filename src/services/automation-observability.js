import { query } from "../database.js";
import { notifyRole } from "./notifications.js";
import { ApiError } from "../errors.js";
import { POLICY } from "./automation-policy.js";
import { planningReason } from "./automation-routing-planning.js";
import { routingDecision,completionDecision,decisionSchemaReady } from "./automation-decisions.js";
import { dispatchPreview } from "./automation-dispatch-preview.js";
export async function operationalSchemaReady(c){return (await c.query(`SELECT to_regclass('dbo."AutomationJobAdvice"') IS NOT NULL AS ready`)).rows[0]?.ready===true;}
export async function recordAdvice(c,job,mode,proposal){
 await c.query(`INSERT INTO dbo."AutomationJobAdvice" ("JobId","Mode","Action","Reason","PolicyVersion","RuleIds") VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT("JobId") DO NOTHING`,[job.Id,mode,proposal.action,String(planningReason(proposal)).slice(0,1000),POLICY.version,JSON.stringify(proposal.ruleIds??[])]);
}
export async function adviseJob(c,job,mode){
 const candidate=(await c.query('SELECT 1 FROM dbo."AutomationWorkflowCandidates" WHERE task=$1 AND entity=$2 AND revision=$3',[job.TaskType,job.EntityId,job.RevisionKey])).rows[0];
 if(!candidate)return {status:"SUPERSEDED",reason:"Source revision superseded; no action."};
 let p;
 if(job.TaskType==="ROUTING")p=await routingDecision(c,job.EntityId);
 else if(job.TaskType==="COMPLETION")p=await completionDecision(c,job.EntityId);
 else p=await dispatchPreview(c,job.EntityId);
 await recordAdvice(c,job,mode,p);
 return {status:p.action==="WAIT_DEPENDENCY"?"WAITING_DEPENDENCY":"HUMAN_REVIEW_REQUIRED",reason:mode+" recommendation "+p.action+": "+planningReason(p)};
}
// Independent lightweight alert path; never modifies report priority or authorizes work.
// Text matches are explicitly unverified reporter-reported concerns, not model findings.
export async function runSafetyOnce(c){
 if(!await operationalSchemaReady(c))return {status:"SCHEMA_NOT_READY",processed:0};
 const row=(await c.query(`WITH reports AS (
 SELECT r.*,
 split_part(COALESCE(r."Description",''),'Supplemental AI image descriptions (DeepAI; unverified, not reporter statements):',1) AS reporter_text
 FROM dbo."Reports" r WHERE r."Status" NOT IN ('RESOLVED','CANCELLED','NO_ACTION','DUPLICATE')
 ), candidates AS (
 SELECT r."Id",r."ReportNo",'ASSESSMENT_CRITICAL' AS signal,
 md5(jsonb_build_array(r."AgentAttemptCount",r."AiRecommendedUrgency",r."RiskImmediateDanger",r."RiskElectricalExposure",r."RiskFireOrSmokeIndicator",r."RiskStructuralInstabilityIndicator",r."RiskActiveFlooding",r."RiskBlockedAccessOrExit")::text) AS fingerprint,r."CreatedAt"
 FROM reports r WHERE r."AgentStatus"='COMPLETED' AND (r."AiRecommendedUrgency"='Critical' OR r."RiskImmediateDanger" OR r."RiskElectricalExposure" OR r."RiskFireOrSmokeIndicator" OR r."RiskStructuralInstabilityIndicator" OR r."RiskActiveFlooding" OR r."RiskBlockedAccessOrExit")
 UNION ALL
 SELECT r."Id",r."ReportNo",'REPORTER_TEXT',md5(r.reporter_text),r."CreatedAt"
 FROM reports r WHERE r."Status" IN ('SUBMITTED','PENDING_REVIEW') AND r.reporter_text~*'(sparking|exposed live wire|smoke|fire alarm|ceiling collaps|wall collaps|blocked fire exit|blocked exit|flooding near electric|electric shock|gas leak|fallen power line|falling debris|collapsed stair|collapsed roof|unprotected drop)'
 ) SELECT c.* FROM candidates c WHERE NOT EXISTS(SELECT 1 FROM dbo."SafetyEscalations" s WHERE s."ReportId"=c."Id" AND s."Signal"=c.signal AND s."Fingerprint"=c.fingerprint)
 -- Oldest pending safety signal gets preference after two minutes.
 ORDER BY CASE WHEN c."CreatedAt"<=clock_timestamp()-interval '2 minutes' THEN 0 WHEN c.signal='ASSESSMENT_CRITICAL' THEN 1 ELSE 2 END,c."CreatedAt",c."Id",c.signal LIMIT 1`)).rows[0];
 if(!row)return {status:"IDLE",processed:0};
 const saved=(await c.query(`INSERT INTO dbo."SafetyEscalations" ("ReportId","Signal","Fingerprint") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING "Id"`,[row.Id,row.signal,row.fingerprint])).rows[0];
 if(!saved)return {status:"IDLE",processed:0};
 const message=row.signal==="REPORTER_TEXT"?row.ReportNo+" contains a reported possible safety concern. Unverified; promptly inspect and follow campus emergency procedures.":row.ReportNo+" has an assessed safety concern requiring prompt human review. Do not wait for automation.";
 for(const role of ["MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF"])await notifyRole(c,role,{type:"SAFETY_TRIAGE_REVIEW",title:"Prompt safety review required",message,entityType:"REPORT",entityId:row.Id,payload:{signal:row.signal},deduplicationKey:"automation-safety:"+saved.Id+":"+role});
 return {status:"COMPLETED",processed:1};
}
export async function evidenceReviewQueue(q=query){
 const r=await q(`SELECT k."Id"::text,k."Purpose",k."UserId",k."PublicId",k."Status",k."ProviderVersion",k."Score",k."CheckedAt",v."Disposition",v."EvidenceReference",v."ReviewedAt"
 FROM dbo."ImageAuthenticityChecks" k LEFT JOIN LATERAL(SELECT r.* FROM dbo."ImageEvidenceReviews" r WHERE r."ImageCheckId"=k."Id" ORDER BY r."Id" DESC LIMIT 1)v ON true
 WHERE k."Status"<>'PASS' ORDER BY k."CheckedAt" DESC,k."Id" DESC LIMIT 100`);
 return r.rows;
}
export async function recordEvidenceReview(c,actor,id,b){
 if(typeof id!=="string"||!/^[1-9][0-9]{0,18}$/.test(id)||BigInt(id)>9223372036854775807n||!["REPLACE_REQUIRED","PROVIDER_RETRY","REFER_TO_SUPERVISOR"].includes(b.disposition)||typeof b.evidenceReference!=="string"||!b.evidenceReference.trim()||b.evidenceReference.trim().length>500)throw new ApiError(400,"Valid evidence disposition and reference required.","VALIDATION_ERROR");
 const u=(await c.query('SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[actor])).rows[0];
 if(!u?.IsActive||!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(u.Role))throw new ApiError(403,"Supervisor or Admin required.","FORBIDDEN");
 const check=(await c.query('SELECT * FROM dbo."ImageAuthenticityChecks" WHERE "Id"=$1 FOR UPDATE',[id])).rows[0];
 if(!check||check.Status==="PASS")throw new ApiError(409,"Rejected or uncertain check required.","AUTOMATION_EVIDENCE_NOT_REVIEWABLE");
 const row=(await c.query(`INSERT INTO dbo."ImageEvidenceReviews" ("ImageCheckId","Disposition","EvidenceReference","ReviewedBy") VALUES ($1,$2,$3,$4) RETURNING *`,[id,b.disposition,b.evidenceReference.trim(),actor])).rows[0];
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","Metadata") VALUES ($1,'USER','AUTOMATION_EVIDENCE_REVIEW','AUTOMATION',$2::jsonb)`,[actor,JSON.stringify({checkId:id,disposition:b.disposition,reference:b.evidenceReference.trim()})]);
 // The check remains immutable/non-PASS; replacement must pass a fresh detector check.
 await notifyRole(c,"MAINTENANCE_SUPERVISOR",{type:"AUTOMATION_EVIDENCE_REVIEW_RECORDED",title:"Image evidence review recorded",message:"A non-pass image check was reviewed. Original screening verdict was retained.",entityType:null,entityId:null,deduplicationKey:"automation-evidence-review:"+row.Id});
 return row;
}
