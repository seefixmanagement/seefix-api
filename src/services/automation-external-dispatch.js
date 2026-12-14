import { isTestReport,testReportIdentity,isTestAccount } from "./automation-test-scope.js";
import { ApiError } from "../errors.js";
import { assignWorkOrder } from "./work-order-assignment.js";
import { createNotification } from "./notifications.js";

// Procurement has already selected the provider. Administrative assignment
// records ownership and queues delivery; it does not attest actual delivery,
// a confirmed site schedule, resources, or permission to perform physical work.
export async function administrativeExternalPreview(c,order){
 if(order.RouteType!=="PROCUREMENT"||!order.ProcurementOutcomeId||!["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(order.ExecutionType)||order.Status!=="PENDING_ASSIGNMENT")return null;
 const ready=(await c.query(`SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name='ExternalDispatches' AND column_name='AdministrativeOnly') AS ready`)).rows[0]?.ready;
 if(!ready)return null;
 const o=(await c.query(`SELECT p.*,h."Status" AS "HandoffStatus",h."MaintenanceReviewId",rv."Decision",rv."Status" AS "ReviewStatus"
 FROM dbo."ProcurementOutcomes" p JOIN dbo."ProcurementHandoffs" h ON h."Id"=p."ProcurementHandoffId"
 JOIN dbo."MaintenanceReviews" rv ON rv."Id"=h."MaintenanceReviewId"
 WHERE p."Id"=$1 AND p."MaintenanceRequestId"=$2 FOR SHARE OF p,h,rv`,[order.ProcurementOutcomeId,order.MaintenanceRequestId])).rows[0];
 if(!o||o.HandoffStatus!=="COMPLETED"||o.ReviewStatus!=="COMPLETED"||o.Decision!=="PROCUREMENT"||o.MaintenanceReviewId!==order.MaintenanceReviewId||o.ExecutionType!==order.ExecutionType||!o.AssignedPartyName?.trim()||(!o.ResponsibleLeadName?.trim()&&!o.ResponsibleLeadUserId))return null;
 if(o.ResponsibleLeadUserId){
  const lead=(await c.query('SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[o.ResponsibleLeadUserId])).rows[0];
  if(!lead?.IsActive||!["WORKER","MAINTENANCE_STAFF","MAINTENANCE_SUPERVISOR"].includes(lead.Role))return null;
 }
 // Do not silently discard an explicit hybrid plan or override a coordinator.
 if((await c.query('SELECT to_regclass(\'dbo."HybridDispatchPlans"\') IS NOT NULL AS ready')).rows[0]?.ready&&(await c.query('SELECT 1 FROM dbo."HybridDispatchPlans" WHERE "WorkOrderId"=$1',[order.Id])).rowCount)return null;
 const existing=(await c.query(`SELECT e.*,u."Role",u."IsActive",u."Email" FROM dbo."ExternalCoordination" e JOIN dbo."Users" u ON u."Id"=e."CoordinatorUserId" JOIN dbo."Users" v ON v."Id"=e."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE e."WorkOrderId"=$1 AND e."ProcurementOutcomeId"=$2 AND e."ExpiresAt">now() AND EXISTS(SELECT 1 FROM dbo."WorkOrders" w WHERE w."Id"=e."WorkOrderId" AND w."UpdatedAt"=e."WorkOrderUpdatedAt")`,[order.Id,o.Id])).rows[0];
 const identity=await testReportIdentity(c,order.ReportId);
 const demo=isTestReport(identity);
 let coordinator,channel="DIRECT_COORDINATION";
 if(existing){
  if(!existing.IsActive||!["WORKER","MAINTENANCE_STAFF","MAINTENANCE_SUPERVISOR"].includes(existing.Role)||isTestAccount(existing.Email)!==demo)return null;
  coordinator=existing.CoordinatorUserId;channel=existing.DeliveryChannel;
  if(channel==="EMAIL"&&!o.ResponsibleLeadEmail?.trim())return null;
 }else{
  // Choose an active maintenance office coordinator, not a repair worker.
  // This is office coordination, not a physical crew availability claim.
  const users=(await c.query(`SELECT u."Id",u."Email" FROM dbo."Users" u WHERE u."IsActive" AND u."Role" IN ('MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR') AND u."Id" IS DISTINCT FROM $1::uuid
  ORDER BY (SELECT count(*) FROM dbo."ExternalDispatches" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."AssignedAt"=d."AssignedAt" WHERE d."CoordinatorUserId"=u."Id" AND w."Status" NOT IN ('COMPLETED','CANCELLED')),CASE WHEN u."Role"='MAINTENANCE_SUPERVISOR' THEN 0 ELSE 1 END,u."Id"`,[o.ResponsibleLeadUserId??null])).rows;
  coordinator=users.find(u=>isTestAccount(u.Email)===demo)?.Id;
 }
 if(!coordinator)return null;
 return {action:"RECOMMEND_EXTERNAL",party:o.AssignedPartyName,leadUserId:o.ResponsibleLeadUserId??null,leadName:o.ResponsibleLeadName??null,coordinatorUserId:coordinator,deliveryChannel:channel,administrativeOnly:true,reason:"Completed Procurement outcome; assign selected provider for coordination only. Delivery, acknowledgment and safe-work readiness remain pending.",executionAllowed:false};
}

export async function dispatchExternal(c,{job,order,preview,actorId,control}){
 if(!["RECOMMEND_EXTERNAL","RECOMMEND_HYBRID"].includes(preview.action)||order.RouteType!=="PROCUREMENT"||!order.ProcurementOutcomeId)throw new ApiError(409,"External recommendation is not eligible.","AUTOMATION_EXTERNAL_NOT_READY");
 const outcome=(await c.query('SELECT * FROM dbo."ProcurementOutcomes" WHERE "Id"=$1 FOR SHARE',[order.ProcurementOutcomeId])).rows[0];
 if(!outcome||outcome.AssignedPartyName!==preview.party||String(outcome.ResponsibleLeadUserId||"")!==String(preview.leadUserId||"")||String(outcome.ResponsibleLeadName||"")!==String(preview.leadName||""))throw new ApiError(409,"Procurement outcome changed.","AUTOMATION_STALE_OUTCOME");
 const operator=(await c.query('SELECT "Id","Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[preview.coordinatorUserId])).rows[0];
 if(!operator?.IsActive||!["WORKER","MAINTENANCE_STAFF","MAINTENANCE_SUPERVISOR"].includes(operator.Role))throw new ApiError(409,"Coordinator no longer eligible.","AUTOMATION_EXTERNAL_NOT_READY");
 await c.query("SELECT set_config('app.user_id',$1,true)",[actorId]);
 const assigned=await assignWorkOrder(c,{id:order.Id,actorId,allowReassign:false,body:{
  assignedPartyName:outcome.AssignedPartyName,responsibleLeadUserId:outcome.ResponsibleLeadUserId??null,
  responsibleLeadName:outcome.ResponsibleLeadName??null,responsibleLeadEmail:outcome.ResponsibleLeadEmail??null,
  responsibleLeadContact:outcome.ResponsibleLeadContact??null,reason:"Automation automatic external assignment; approval "+control.ApprovalReference
 }});
 let delivery=(await c.query(`INSERT INTO dbo."ExternalDispatches" ("WorkOrderId","ProcurementOutcomeId","JobId","CoordinatorUserId","AssignedAt","DeliveryChannel","InternalLeadUserId")
 SELECT "Id",$2,$3,$4,"AssignedAt",$5,$6 FROM dbo."WorkOrders" WHERE "Id"=$1 RETURNING *`,[order.Id,outcome.Id,job.Id,operator.Id,preview.deliveryChannel,preview.internalLeadUserId??null])).rows[0];
 if(preview.administrativeOnly===true)delivery=(await c.query('UPDATE dbo."ExternalDispatches" SET "AdministrativeOnly"=true WHERE "Id"=$1 RETURNING *',[delivery.Id])).rows[0];
 await createNotification(c,{userId:operator.Id,type:"WORK_ORDER_ASSIGNED",title:"External work coordination required",
  message:assigned.WorkOrderNo+" is assigned to the approved external party. Record actual delivery and acknowledgment before starting work.",
  entityType:"WORK_ORDER",entityId:order.Id,payload:{status:"ASSIGNED",deliveryStatus:"PENDING_DELIVERY"},
  deduplicationKey:"automation-external:"+job.Id+":coordinator"});
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","OldData","NewData","Metadata")
 VALUES ($1,'SYSTEM',$6,'WORK_ORDER',$2,$3::jsonb,$4::jsonb,$5::jsonb)`,[actorId,order.Id,JSON.stringify({status:order.Status}),JSON.stringify({status:assigned.Status,party:assigned.AssignedPartyName,leadUserId:assigned.ResponsibleLeadUserId,coordinatorUserId:operator.Id,deliveryStatus:delivery.Status,administrativeOnly:preview.administrativeOnly===true}),JSON.stringify({jobId:String(job.Id),revision:job.RevisionKey,policy:preview.action==="RECOMMEND_HYBRID"?"DP-004":"DP-003",crewUserIds:preview.crewUserIds??[],internalLeadUserId:preview.internalLeadUserId??null,approvalReference:control.ApprovalReference,approvedBy:control.ApprovedBy}),preview.action==="RECOMMEND_HYBRID"?"AUTOMATION_DISPATCH_HYBRID":"AUTOMATION_DISPATCH_EXTERNAL"]);
 return {assigned,delivery};
}
export async function externalDispatchSchemaReady(db){
 return (await db.query(`SELECT to_regclass('dbo."ExternalDispatches"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
}
export async function currentExternalDispatch(db,id){
 if(!(await externalDispatchSchemaReady(db)))return null;
 return (await db.query(`SELECT d.* FROM dbo."ExternalDispatches" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."AssignedAt"=d."AssignedAt" AND w."ProcurementOutcomeId"=d."ProcurementOutcomeId" WHERE w."Id"=$1`,[id])).rows[0]??null;
}
export async function recordExternalDelivery(c,{id,user,step,reference}){
 if(!["DELIVERED","ACKNOWLEDGED"].includes(step)||typeof reference!=="string"||!reference.trim()||reference.trim().length>500)throw new ApiError(400,"Delivery or acknowledgment step and evidence reference required.","VALIDATION_ERROR");
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 const order=(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[id])).rows[0];
 if(!order)throw new ApiError(404,"Work Order not found.","WORK_ORDER_NOT_FOUND");
 const d=await currentExternalDispatch(c,id);
 if(!d||order.Status!=="ASSIGNED")throw new ApiError(409,"No current external assignment awaiting acknowledgment.","AUTOMATION_EXTERNAL_NOT_READY");
 if(d.CoordinatorUserId!==user.id&&!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(user.role))throw new ApiError(403,"Only the assigned coordinator or supervisor can attest delivery.","FORBIDDEN");
 const actor=(await c.query('SELECT "Id","IsActive","Role" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[user.id])).rows[0];
 if(!actor?.IsActive||actor.Role!==user.role)throw new ApiError(403,"Active authorized account required.","FORBIDDEN");
 if(d.Status===step)return d; // idempotent retry; don't silently replace evidence
 if((step==="DELIVERED"&&d.Status!=="PENDING_DELIVERY")||(step==="ACKNOWLEDGED"&&d.Status!=="DELIVERED"))throw new ApiError(409,"Delivery must be recorded before acknowledgment.","AUTOMATION_EXTERNAL_SEQUENCE");
 const update=step==="DELIVERED"?`"DeliveryReference"=$2,"DeliveredBy"=$3,"DeliveredAt"=clock_timestamp()`:`"AcknowledgmentReference"=$2,"AcknowledgedBy"=$3,"AcknowledgedAt"=clock_timestamp()`;
 const result=(await c.query(`UPDATE dbo."ExternalDispatches" SET ${update},"Status"=$4 WHERE "Id"=$1 RETURNING *`,[d.Id,reference.trim(),user.id,step])).rows[0];
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","OldData","NewData") VALUES ($1,'USER',$2,'WORK_ORDER',$3,$4::jsonb,$5::jsonb)`,[user.id,"AUTOMATION_EXTERNAL_"+step,id,JSON.stringify(d),JSON.stringify(result)]);
 return result;
}
