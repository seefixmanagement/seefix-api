import { ApiError } from "../errors.js";
const fail=(message,code="VALIDATION_ERROR",status=400)=>{throw new ApiError(status,message,code);};
export async function hybridSchemaReady(c){return (await c.query(`SELECT to_regclass('dbo."HybridDispatchPlans"') IS NOT NULL AS ready`)).rows[0]?.ready===true;}
export async function getHybridPlan(c,id){
 if(!await hybridSchemaReady(c))return null;
 return (await c.query(`SELECT p.*,p."WorkOrderUpdatedAt"=w."UpdatedAt" AND p."ProcurementOutcomeId"=w."ProcurementOutcomeId" AS "CurrentRevision",
 u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') AS "VerifierActive"
 FROM dbo."HybridDispatchPlans" p JOIN dbo."WorkOrders" w ON w."Id"=p."WorkOrderId" JOIN dbo."Users" u ON u."Id"=p."VerifiedBy" WHERE p."WorkOrderId"=$1`,[id])).rows[0]??null;
}
async function authorized(c,actor){
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 const u=(await c.query('SELECT "IsActive","Role" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[actor])).rows[0];
 if(!u?.IsActive||!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(u.Role))fail("Authorized supervisor required.","FORBIDDEN",403);
}
export async function saveHybridPlan(c,actor,id,b){
 await authorized(c,actor);
 if(!await hybridSchemaReady(c))fail("Hybrid schema not installed.","AUTOMATION_SCHEMA_NOT_READY",503);
 const count=b.internalCrewSize,reference=typeof b.evidenceReference==="string"?b.evidenceReference.trim():"",department=b.requiredDepartment??null,expiry=new Date(b.expiresAt);
 if(!Number.isInteger(count)||count<1||count>8||!reference||reference.length>500||b.confirmApprovedScope!==true||typeof b.expiresAt!=="string"||!Number.isFinite(expiry.getTime())||expiry<=new Date()||expiry.getTime()>Date.now()+30*86400000||(department!==null&&(typeof department!=="string"||!department.trim()||department.length>180)))fail("Verified internal support plan, crew size and expiry required.");
 const w=(await c.query(`SELECT w.*,w."UpdatedAt"::text AS "ExactRevision",h."Status" AS "HandoffStatus",o."ExecutionType" AS "OutcomeType"
 FROM dbo."WorkOrders" w JOIN dbo."ProcurementOutcomes" o ON o."Id"=w."ProcurementOutcomeId" AND o."MaintenanceRequestId"=w."MaintenanceRequestId"
 JOIN dbo."ProcurementHandoffs" h ON h."Id"=o."ProcurementHandoffId" AND h."MaintenanceReviewId"=w."MaintenanceReviewId" WHERE w."Id"=$1 FOR UPDATE OF w`,[id])).rows[0];
 if(!w||w.Status!=="PENDING_ASSIGNMENT"||w.RouteType!=="PROCUREMENT"||!["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(w.ExecutionType)||w.ExecutionType!==w.OutcomeType||w.HandoffStatus!=="COMPLETED"||w.ExactRevision!==b.expectedRevision)fail("Current approved external outcome required.","AUTOMATION_STALE_WORK_ORDER",409);
 const row=(await c.query(`INSERT INTO dbo."HybridDispatchPlans" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","InternalCrewSize","RequiredDepartment","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,$3,$4,$5,$6 FROM dbo."WorkOrders" WHERE "Id"=$1 ON CONFLICT("WorkOrderId") DO UPDATE SET "ProcurementOutcomeId"=EXCLUDED."ProcurementOutcomeId","WorkOrderUpdatedAt"=EXCLUDED."WorkOrderUpdatedAt","InternalCrewSize"=EXCLUDED."InternalCrewSize","RequiredDepartment"=EXCLUDED."RequiredDepartment","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=clock_timestamp(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,count,department?.trim()??null,reference,actor,expiry])).rows[0];
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") VALUES ($1,'USER','AUTOMATION_HYBRID_PLAN','WORK_ORDER',$2,$3::jsonb)`,[actor,id,JSON.stringify(row)]);
 await c.query('UPDATE dbo."AutomationControl" SET "Revision"="Revision"+1 WHERE "Id"=1');return row;
}
export async function reserveHybridCrew(c,job,order,preview,recheck){
 const ids=[...new Set(preview.crewUserIds)].sort();
 if(!ids.length||!ids.includes(preview.internalLeadUserId)||ids.includes(order.ResponsibleLeadUserId))fail("Invalid hybrid crew.","AUTOMATION_STALE_CREW",409);
 const members=(await c.query('SELECT "Id","FullName","Role","DepartmentOrTrade","Phone","IsActive" FROM dbo."Users" WHERE "Id"=ANY($1::uuid[]) ORDER BY "Id" FOR UPDATE',[ids])).rows;
 if(members.length!==ids.length||members.some(x=>!x.IsActive))fail("Hybrid crew changed.","AUTOMATION_STALE_CREW",409);
 const fresh=await recheck();
 if(fresh.action!=="RECOMMEND_HYBRID"||fresh.internalLeadUserId!==preview.internalLeadUserId||JSON.stringify([...fresh.crewUserIds].sort())!==JSON.stringify(ids))fail("Hybrid crew eligibility changed.","AUTOMATION_STALE_CREW",409);
 for(const m of members){
  await c.query('INSERT INTO dbo."DispatchReservations" ("WorkOrderId","UserId","JobId") VALUES ($1,$2,$3)',[order.Id,m.Id,job.Id]);
  await c.query(`INSERT INTO dbo."WorkOrderPeople" ("WorkOrderId","UserId","FullName","RoleOrTrade","Contact","IsLead","Notes") VALUES ($1,$2,$3,$4,$5,false,$6)`,[order.Id,m.Id,m.FullName,m.DepartmentOrTrade||m.Role,m.Phone,m.Id===preview.internalLeadUserId?"Automation hybrid internal support lead":"Automation hybrid internal support"]);
 }
 return members;
}
export async function resetExternalDispatch(c,actor,id,b){
 await authorized(c,actor);
 const reason=typeof b.reason==="string"?b.reason.trim():"";
 if(!reason||reason.length>500||typeof b.dispatchId!=="string"||!/^\d+$/.test(b.dispatchId))fail("Current dispatch ID and reset reason required.");
 const order=(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[id])).rows[0];
 const d=(await c.query(`SELECT d.* FROM dbo."ExternalDispatches" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."AssignedAt"=d."AssignedAt" WHERE d."Id"=$1 AND d."WorkOrderId"=$2 AND d."ResetAt" IS NULL FOR UPDATE OF d`,[b.dispatchId,id])).rows[0];
 if(!order||order.Status!=="ASSIGNED"||!d)fail("Only current external assignments before work starts can be reset.","AUTOMATION_EXTERNAL_OVERRIDE_REQUIRED",409);
 if(d.Status!=="PENDING_DELIVERY"&&b.confirmExternalCancellation!==true)fail("Confirm actual external cancellation before resetting a delivered assignment.");
 await c.query('UPDATE dbo."ExternalDispatches" SET "ResetAt"=clock_timestamp(),"ResetBy"=$2,"ResetReason"=$3 WHERE "Id"=$1',[d.Id,actor,reason]);
 await c.query(`DELETE FROM dbo."WorkOrderPeople" p WHERE p."WorkOrderId"=$1 AND EXISTS(SELECT 1 FROM dbo."DispatchReservations" r WHERE r."WorkOrderId"=p."WorkOrderId" AND r."UserId"=p."UserId" AND r."ReleasedAt" IS NULL)`,[id]);
 await c.query('UPDATE dbo."DispatchReservations" SET "ReleasedAt"=clock_timestamp() WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[id]);
 const row=(await c.query(`UPDATE dbo."WorkOrders" SET "Status"='PENDING_ASSIGNMENT',"AssignedAt"=NULL,"AssignedBy"=NULL,"UpdatedAt"=clock_timestamp() WHERE "Id"=$1 RETURNING *`,[id])).rows[0];
 await c.query(`UPDATE dbo."WorkflowActionItems" SET "Status"='OPEN',"CompletedBy"=NULL,"CompletedAt"=NULL,"UpdatedAt"=clock_timestamp() WHERE "EntityType"='WORK_ORDER' AND "EntityId"=$1 AND "ActionType"='ASSIGN_WORK_ORDER' AND "Status"='COMPLETED'`,[id]);
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") VALUES ($1,'USER','AUTOMATION_EXTERNAL_RESET','WORK_ORDER',$2,$3::jsonb)`,[actor,id,JSON.stringify({dispatchId:String(d.Id),reason,deliveryStatus:d.Status})]);
 return row;
}
