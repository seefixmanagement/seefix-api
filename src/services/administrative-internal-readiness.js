import { ApiError } from "../errors.js";
const nonblank=v=>typeof v==="string"&&v.trim().length>0;
const time=v=>v==null?NaN:new Date(v).getTime();
export async function administrativeInternal(c,reviewId){
 return (await c.query(`SELECT COALESCE(to_jsonb(rv)->>'AgentPromptVersion'='administrative-internal-v1',false) AND rv."Decision"='INTERNAL' AND rv."Status"='COMPLETED' AS eligible FROM dbo."MaintenanceReviews" rv WHERE rv."Id"=$1`,[reviewId])).rows[0]?.eligible===true;
}
export async function administrativeExternal(c,order){
 if(order?.RouteType!=="PROCUREMENT"||!["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(order.ExecutionType))return false;
 const schema=(await c.query(`SELECT to_regclass('dbo."ExternalDispatches"') IS NOT NULL AS ready`)).rows[0]?.ready;
 if(!schema)return false;
 return (await c.query(`SELECT EXISTS(SELECT 1 FROM dbo."ExternalDispatches" d WHERE d."WorkOrderId"=$1 AND d."AssignedAt"=$2 AND d."ProcurementOutcomeId"=$3 AND COALESCE(to_jsonb(d)->>'AdministrativeOnly','false')='true') AS eligible`,[order.Id,order.AssignedAt,order.ProcurementOutcomeId])).rows[0]?.eligible===true;
}
export function validAdministrativeClearance(order,ready,now=new Date()){
 return !!ready&&Number.isFinite(time(order?.UpdatedAt))&&time(ready.WorkOrderUpdatedAt)===time(order.UpdatedAt)
  &&time(ready.ExpiresAt)>new Date(now).getTime()
  &&nonblank(ready.SafetyClearanceReference)&&nonblank(ready.VerifiedScopeOfWork)
  &&!/(demo[\s_-]*only|simulat|regression[\s_-]*test)/i.test(ready.SafetyClearanceReference)
  &&ready.VerifiedScopeOfWork===order.Instructions
  &&["MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady"].every(k=>ready[k]===true);
}
export async function assertAdministrativeStartClearance(c,id,{order:existingOrder}={}){
 const order=existingOrder??(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[id])).rows[0];
 if(!order)return;
 const leadOnly=order.RouteType==="INTERNAL"&&order.ExecutionType==="INTERNAL"&&(await c.query(`SELECT EXISTS(SELECT 1 FROM dbo."AuditLogs" a WHERE a."EntityType"='WORK_ORDER' AND a."EntityId"=$1 AND a."Action"='AUTOMATION_DISPATCH_INTERNAL' AND a."Metadata"->>'assignmentOnly'='true') AS eligible`,[id])).rows[0]?.eligible===true;
 if(!leadOnly&&!await administrativeInternal(c,order.MaintenanceReviewId)&&!await administrativeExternal(c,order))return;
 const ready=(await c.query(`SELECT d.* FROM dbo."DispatchReadiness" d JOIN dbo."Users" u ON u."Id"=d."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE d."WorkOrderId"=$1`,[id])).rows[0];
 const hours=Number(order.PlannedLaborHours),start=time(order.PlannedStartAt);
 if(!validAdministrativeClearance(order,ready)||!Number.isFinite(start)||start>Date.now()||!Number.isFinite(hours)||hours<=0||time(ready.ExpiresAt)<Date.now()+hours*3600000)
  throw new ApiError(409,"Verified site clearance, approved scope and a current scheduled work window are required before starting.","ADMINISTRATIVE_WORK_NOT_READY");
}
