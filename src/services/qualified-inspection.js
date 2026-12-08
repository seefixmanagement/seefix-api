import { isDeepStrictEqual } from "node:util";
import { ApiError } from "../errors.js";
import { createNotification } from "./notifications.js";
import { isTestAccount,isTestReport,testReportIdentity } from "./automation-test-scope.js";
import { hasReviewMarker } from "./image-quality.js";
const risks=["RiskImmediateDanger","RiskElectricalExposure","RiskFireOrSmokeIndicator","RiskStructuralInstabilityIndicator","RiskActiveFlooding","RiskBlockedAccessOrExit","RiskPublicAccessExposure"];
const staff=["ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF"];
const eligibleRoles=["WORKER","MAINTENANCE_STAFF","MAINTENANCE_SUPERVISOR"];
const clean=(v,max)=>typeof v==="string"&&v.trim().length>=3&&v.trim().length<=max?v.trim():null;
const fail=(msg,status=409)=>{throw new ApiError(status,msg,"INSPECTION_NOT_ELIGIBLE");};
export async function inspectionSchemaReady(c){
 return (await c.query(`SELECT to_regclass('dbo."InspectionAssignments"') IS NOT NULL AND to_regclass('dbo."InspectionCategorySkills"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
}
export function inspectionEvidence(r,m){
 const a=r?.AssessmentJson?.assessment,v=a?.risk_verification,d=m?.AgentRecommendationJson;
 if(r?.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED"||r.ScopeDecision!=="Facility Issue"||m?.Status!=="DRAFT")return null;
 if(!["Medium","High"].includes(r.AiAnalysisCertainty)||!["Low","Medium","High"].includes(r.AiRecommendedUrgency)||!risks.every(k=>r[k]===false)||a?.field_safety_review_required!==false||hasReviewMarker(r.Notes))return null;
 if(v?.status!=="evidence_normalized"||v.partial_evidence!==false||v.scope_conflict_corrected!==false||!Array.isArray(v.unsupported_claims)||v.unsupported_claims.length)return null;
 if(!Array.isArray(a.defect_findings)||!a.defect_findings.length||a.defect_findings.length>4||a.defect_findings.some(f=>!clean(f.component,100)||!clean(f.condition,300)||!clean(f.category_hint,150)||!f.risk_flags||!["immediate_danger","electrical_exposure","fire_or_smoke_indicator","structural_instability_indicator","active_flooding","blocked_access_or_exit","public_access_exposure"].every(k=>f.risk_flags[k]===false)))return null;
 if(d?.sourceAssessmentPromptVersion!==r.AiPromptVersion||!isDeepStrictEqual(d?.defectFindings,a.defect_findings)||m.EffectiveCategory!==r.AiCategory)return null;
 const cats=[...new Set([r.AiCategory,...a.defect_findings.map(f=>f.category_hint).filter(Boolean)])].sort();
 if(cats.some(x=>!clean(x,150)))return null;
 // A genuine risk escalation must not become an ordinary site inspection.
 if(cats.some(x=>["Electrical and Fire Safety","Access and Safety Hazards"].includes(x)))return null;
 return cats;
}
async function source(c,id){
 const r=(await c.query(`SELECT r.*,dbo."AutomationRoutingRevision"(r."Id") AS "SourceRevision" FROM dbo."Reports" r WHERE r."Id"=$1 FOR UPDATE OF r`,[id])).rows[0];
 const m=(await c.query(`SELECT * FROM dbo."MaintenanceRequests" WHERE "ReportId"=$1 FOR UPDATE`,[id])).rows[0];
 return {r,m};
}
async function reportChanging(c,id){
 return (await c.query(`SELECT EXISTS(SELECT 1 FROM dbo."AssessmentRegenerationJobs" WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')) OR EXISTS(SELECT 1 FROM dbo."MaintenanceRequestDraftJobs" WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')) AS busy`,[id])).rows[0]?.busy===true;
}
export async function activeInspectionForUser(c,id){
 if(!id||!await inspectionSchemaReady(c))return false;
 return (await c.query(`SELECT 1 FROM dbo."InspectionAssignments" WHERE "AssignedUserId"=$1 AND "Status"='ASSIGNED' LIMIT 1`,[id])).rowCount>0;
}
export async function activeInspectionForReport(c,id){
 if(!await inspectionSchemaReady(c))return false;
 return (await c.query(`SELECT 1 FROM dbo."InspectionAssignments" WHERE "ReportId"=$1 AND "Status"='ASSIGNED' LIMIT 1`,[id])).rowCount>0;
}
export async function closeReportInspection(c,id,actor,reason){
 if(!await inspectionSchemaReady(c))return;
 const rows=(await c.query(`SELECT * FROM dbo."InspectionAssignments" WHERE "ReportId"=$1 AND "Status"='ASSIGNED' FOR UPDATE`,[id])).rows;
 for(const row of rows)await cancel(c,row,actor,reason);
}
async function requirements(c,cats){
 const rows=(await c.query(`SELECT d."Name" AS category,s."Id" AS "SkillId",s."Name" AS "SkillName",i."MinimumProficiencyLevel" AS level
 FROM dbo."InspectionCategorySkills" i JOIN dbo."DamageCategories" d ON d."Id"=i."CategoryId" AND d."IsActive" JOIN dbo."Skills" s ON s."Id"=i."SkillId" AND s."IsActive"
 WHERE d."Name"=ANY($1::text[]) ORDER BY d."Name" FOR SHARE OF d,s,i`,[cats])).rows;
 return rows.length===cats.length?rows:null;
}
async function eligible(c,skills,demo,start,end,onlyId=null,ownAssignment=null){
 const users=(await c.query(`SELECT u."Id",u."Email",u."FullName" FROM dbo."Users" u
 WHERE u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR')
 AND ($4::uuid IS NULL OR u."Id"=$4)
 AND EXISTS(SELECT 1 FROM dbo."WorkerAvailability" a JOIN dbo."Users" v ON v."Id"=a."RecordedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE a."UserId"=u."Id" AND a."RevokedAt" IS NULL AND a."AvailableFrom"<=$2 AND a."AvailableUntil">=$3)
 AND NOT EXISTS(SELECT 1 FROM dbo."WorkerLeave" l WHERE l."UserId"=u."Id" AND l."RevokedAt" IS NULL AND l."LeaveFrom"<$3 AND l."LeaveUntil">$2)
 AND NOT EXISTS(SELECT 1 FROM dbo."WorkOrders" w WHERE w."Status" NOT IN ('COMPLETED','CANCELLED') AND (w."ResponsibleLeadUserId"=u."Id" OR EXISTS(SELECT 1 FROM dbo."WorkOrderPeople" p WHERE p."WorkOrderId"=w."Id" AND p."UserId"=u."Id")))
 AND NOT EXISTS(SELECT 1 FROM dbo."InspectionAssignments" i WHERE i."AssignedUserId"=u."Id" AND i."Status"='ASSIGNED' AND ($5::uuid IS NULL OR i."Id"<>$5))
 AND NOT EXISTS(SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS s("SkillId" uuid,level int) WHERE NOT EXISTS(
  SELECT 1 FROM dbo."WorkerQualifications" q JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
  WHERE q."UserId"=u."Id" AND q."SkillId"=s."SkillId" AND q."Proficiency">=s.level AND q."RevokedAt" IS NULL AND q."ExpiresAt">=$3
   AND ($6::boolean OR COALESCE(q."EvidenceReference",'') !~* '(demo[[:space:]_-]*only|regression[[:space:]_-]*test|simulated[[:space:]_-]*demo)')))
 ORDER BY (SELECT count(*) FROM dbo."InspectionAssignments" i WHERE i."AssignedUserId"=u."Id" AND i."Status"='SUBMITTED'),u."Id" FOR UPDATE OF u`,[JSON.stringify(skills),start,end,onlyId,ownAssignment,demo])).rows;
 return users.filter(u=>isTestAccount(u.Email)===demo);
}
async function audit(c,actor,action,row,meta={},system=false){
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") VALUES ($1,$2,$3,'REPORT',$4,$5::jsonb)`,[actor,system?"SYSTEM":"USER",action,row.ReportId,JSON.stringify({inspectionId:row.Id,...meta})]);
}
async function cancel(c,row,actor,reason,system=false){
 const updated=(await c.query(`UPDATE dbo."InspectionAssignments" SET "Status"='CANCELLED',"FinishedAt"=now(),"FinishedBy"=$2,"Findings"=$3 WHERE "Id"=$1 AND "Status"='ASSIGNED' RETURNING *`,[row.Id,actor,reason])).rows[0];
 if(updated){
  await audit(c,actor,"INSPECTION_CANCELLED",updated,{reason},system);
  await createNotification(c,{userId:row.AssignedUserId,type:"INSPECTION_CANCELLED",title:"Inspection assignment cancelled",message:"Do not proceed with this inspection. "+reason,entityType:"REPORT",entityId:row.ReportId,deduplicationKey:"inspection:"+row.Id+":cancelled"});
 }
 return updated;
}
// Called inside the fenced workflow transaction before any repair action.
export async function inspectionRoutingHold(c,{reportId,actorId}){
 if(!await inspectionSchemaReady(c))return null;
 const {r}=await source(c,reportId);
 if(!r)return null;
 const row=(await c.query(`SELECT * FROM dbo."InspectionAssignments" WHERE "ReportId"=$1 ORDER BY "CreatedAt" DESC,"Id" DESC LIMIT 1 FOR UPDATE`,[reportId])).rows[0];
 if(!row)return null;
 if(row.Status==="ASSIGNED"&&row.SourceRevision!==r.SourceRevision){
  await cancel(c,row,actorId,"Report assessment or draft changed; the previous inspection is no longer current.",true);
  return null;
 }
 if(row.SourceRevision!==r.SourceRevision)return null;
 return {status:"HUMAN_REVIEW_REQUIRED",reason:row.Status==="ASSIGNED"?"Qualified inspection assigned; awaiting findings.":row.Status==="SUBMITTED"?"Inspection findings submitted; supervisor review required.":"Inspection cancelled; supervisor review required."};
}
export async function tryInspectionAssignment(c,{reportId,actorId}){
 if(!await inspectionSchemaReady(c))return null;
 const {r,m}=await source(c,reportId),cats=inspectionEvidence(r,m);
 if(!cats)return null;
 if(await reportChanging(c,reportId))return {status:"WAITING_DEPENDENCY",reason:"Awaiting current reassessment or draft generation."};
 const location=(await c.query(`SELECT CASE WHEN $1::uuid IS NOT NULL THEN EXISTS(SELECT 1 FROM dbo."FacilityLocations" l JOIN dbo."Buildings" b ON b."Id"=l."BuildingId" AND b."IsActive" WHERE l."Id"=$1 AND l."IsActive") ELSE (SELECT count(*)=1 FROM dbo."Buildings" WHERE "Name"=$2 AND "IsActive") END AS known`,[r.LocationId??null,r.Building??null])).rows[0];
 if(location?.known!==true)return null;
 if((await c.query(`SELECT 1 FROM dbo."ReportDuplicateCandidates" d JOIN dbo."Reports" t ON t."Id"=d."CandidateReportId" WHERE d."SourceReportId"=$1 AND d."Status" IN ('PENDING','CONFIRMED') AND t."Status" NOT IN ('RESOLVED','CANCELLED','NO_ACTION','DUPLICATE') UNION ALL SELECT 1 FROM dbo."Reports" t WHERE t."Id"<>$1 AND t."LocationId"=$2 AND t."AiCategory"=$3 AND t."Status" NOT IN ('RESOLVED','CANCELLED','NO_ACTION','DUPLICATE') UNION ALL SELECT 1 FROM dbo."RoutingEvidence" WHERE "ReportId"=$1 AND "Kind" IN ('DUPLICATE_VERIFIED','NO_ACTION_VERIFIED') AND "ExpiresAt">now() LIMIT 1`,[r.Id,r.LocationId??null,r.AiCategory])).rowCount)return null;
 const images=(await c.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM dbo."ImageAuthenticityChecks" k WHERE k."EntityId"=$1 AND k."Purpose"='report-image' AND k."AssetId"=i."CloudinaryAssetId" AND k."PublicId"=i."PublicId" AND k."AssetVersion"=i."Version" AND k."Status" IN ('SUSPECTED_SYNTHETIC','INCONCLUSIVE')))::int AS suspicious FROM dbo."ReportImages" i WHERE i."ReportId"=$1`,[r.Id])).rows[0];
 if(!images?.total||images.suspicious>0)return null;
 const latest=(await c.query(`SELECT * FROM dbo."InspectionAssignments" WHERE "ReportId"=$1 ORDER BY "CreatedAt" DESC,"Id" DESC LIMIT 1 FOR UPDATE`,[r.Id])).rows[0];
 if(latest?.Status==="ASSIGNED"&&latest.SourceRevision!==r.SourceRevision){
  await cancel(c,latest,actorId,"Report assessment or draft changed; do not use the old assignment.",true);
 }
 if(latest?.SourceRevision===r.SourceRevision)return {status:"HUMAN_REVIEW_REQUIRED",reason:latest.Status==="ASSIGNED"?"Qualified inspection already assigned; awaiting findings.":latest.Status==="SUBMITTED"?"Inspection findings submitted; supervisor review required.":"Inspection cancelled; supervisor review required."};
 const skills=await requirements(c,cats);
 if(!skills)return {status:"HUMAN_REVIEW_REQUIRED",reason:"Inspection skill mapping missing for one or more assessed trades."};
 const start=new Date(Date.now()+5*60000),end=new Date(start.getTime()+60*60000);
 const demo=isTestReport(await testReportIdentity(c,r.Id));
 const [user]=await eligible(c,skills,demo,start,end);
 if(!user)return {status:"WAITING_DEPENDENCY",reason:"No available independently qualified inspector covers all assessed trades."};
 const row=(await c.query(`INSERT INTO dbo."InspectionAssignments" ("ReportId","AssignedUserId","SourceRevision","RequiredSkills","PlannedStartAt","PlannedEndAt","AssignedBy") VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING *`,[r.Id,user.Id,r.SourceRevision,JSON.stringify(skills),start,end,actorId])).rows[0];
 await audit(c,actorId,"AUTOMATION_INSPECTION_ASSIGNED",row,{assignedUserId:user.Id,skills,sourceRevision:r.SourceRevision},true);
 await createNotification(c,{userId:user.Id,type:"INSPECTION_ASSIGNED",title:"Qualified inspection assigned",message:r.ReportNo+" requires non-invasive inspection only. Verify authorization and safe access independently before any visit. Do not repair or certify safety.",entityType:"REPORT",entityId:r.Id,deduplicationKey:"inspection:"+row.Id+":assigned",payload:{inspectionId:row.Id}});
 return {status:"HUMAN_REVIEW_REQUIRED",reason:"Qualified inspector assigned. Await inspection findings and human repair authorization.",executed:true,action:"INSPECTION_ASSIGNED"};
}
export async function inspectionForReport(c,id,user){
 if(!await inspectionSchemaReady(c))return null;
 const row=(await c.query(`SELECT i.*,u."FullName" AS "InspectorName",r."Status" AS "ReportStatus",i."SourceRevision"=dbo."AutomationRoutingRevision"(r."Id") AS "CurrentRevision" FROM dbo."InspectionAssignments" i JOIN dbo."Users" u ON u."Id"=i."AssignedUserId" JOIN dbo."Reports" r ON r."Id"=i."ReportId" WHERE i."ReportId"=$1 AND ($2::boolean OR i."AssignedUserId"=$3) ORDER BY i."CreatedAt" DESC,i."Id" DESC LIMIT 1`,[id,staff.includes(user.role),user.id])).rows[0]??null;
 return row;
}
export async function finishInspection(c,id,user,body){
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 if(!await inspectionSchemaReady(c))fail("Inspection schema unavailable.",503);
 const {r,m}=await source(c,id);
 const row=(await c.query(`SELECT * FROM dbo."InspectionAssignments" WHERE "ReportId"=$1 AND "Id"=$2 FOR UPDATE`,[id,body.inspectionId])).rows[0];
 const actor=(await c.query(`SELECT "Id","Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE`,[user.id])).rows[0];
 if(!actor?.IsActive||!row||(!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(actor.Role)&&row.AssignedUserId!==user.id))fail("Inspection assignment not found.",404);
 if(row.Status!=="ASSIGNED")fail("Current inspection assignment required.");
 if(body.action==="cancel"){
  if(!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(actor.Role))fail("Supervisor authorization required.",403);
  const reason=clean(body.findings,2000);if(!reason)fail("Cancellation reason required.",400);
  return cancel(c,row,user.id,reason);
 }
 if(body.action!=="submit"||row.AssignedUserId!==user.id||!eligibleRoles.includes(actor.Role))fail("Only the assigned inspector may submit findings.",403);
 if(await reportChanging(c,id)||row.SourceRevision!==r?.SourceRevision||!inspectionEvidence(r,m))fail("Report changed; supervisor must cancel the old assignment.");
 const findings=clean(body.findings,4000),access=clean(body.accessReference,500);
 if(!findings||!access||body.confirmInspectionOnly!==true)fail("Findings, independently verified safe access/authorization reference and inspection-only confirmation required.",400);
 const cats=inspectionEvidence(r,m),skills=await requirements(c,cats);
 const now=new Date();
 if(!skills||!isDeepStrictEqual(skills,row.RequiredSkills)||now<new Date(row.PlannedStartAt)||now>new Date(row.PlannedEndAt)||!(await eligible(c,skills,isTestReport(await testReportIdentity(c,id)),now,now,user.id,row.Id)).length)fail("Current verified skills and inspection availability required; ask supervisor to reschedule or cancel.");
 const updated=(await c.query(`UPDATE dbo."InspectionAssignments" SET "Status"='SUBMITTED',"Findings"=$2,"AccessReference"=$3,"FinishedBy"=$4,"FinishedAt"=now() WHERE "Id"=$1 RETURNING *`,[row.Id,findings,access,user.id])).rows[0];
 await audit(c,user.id,"INSPECTION_FINDINGS_SUBMITTED",updated);
 const supervisors=(await c.query(`SELECT "Id","Email" FROM dbo."Users" WHERE "IsActive" AND "Role"='MAINTENANCE_SUPERVISOR'`)).rows;
 const demo=isTestReport(await testReportIdentity(c,id));
 for(const supervisor of supervisors.filter(x=>isTestAccount(x.Email)===demo))await createNotification(c,{userId:supervisor.Id,type:"INSPECTION_SUBMITTED",title:"Inspection findings ready",message:r.ReportNo+" requires maintenance review. No repair or resolution has been authorized.",entityType:"REPORT",entityId:id,deduplicationKey:"inspection:"+row.Id+":submitted"});
 return updated;
}
