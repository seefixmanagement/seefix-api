import { ApiError } from "../errors.js";
const nonblank=v=>typeof v==="string"&&v.trim().length>0;
export async function administrativeInternal(c,reviewId){
 return (await c.query(`SELECT COALESCE(to_jsonb(rv)->>'AgentPromptVersion'='administrative-internal-v1',false) AND rv."Decision"='INTERNAL' AND rv."Status"='COMPLETED' AS eligible FROM dbo."MaintenanceReviews" rv WHERE rv."Id"=$1`,[reviewId])).rows[0]?.eligible===true;
}
export function validAdministrativeClearance(order,ready,now=new Date()){
 return !!ready&&Number.isFinite(Date.parse(order?.UpdatedAt))&&Date.parse(ready.WorkOrderUpdatedAt)===Date.parse(order.UpdatedAt)
  &&Date.parse(ready.ExpiresAt)>new Date(now).getTime()
  &&nonblank(ready.SafetyClearanceReference)&&nonblank(ready.VerifiedScopeOfWork)
  &&!/(demo[\s_-]*only|simulat|regression[\s_-]*test)/i.test(ready.SafetyClearanceReference)
  &&ready.VerifiedScopeOfWork===order.Instructions
  &&["MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady"].every(k=>ready[k]===true);
}
export async function assertAdministrativeStartClearance(c,id){
 const order=(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[id])).rows[0];
 if(!order||!await administrativeInternal(c,order.MaintenanceReviewId))return;
 const ready=(await c.query(`SELECT d.* FROM dbo."DispatchReadiness" d JOIN dbo."Users" u ON u."Id"=d."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE d."WorkOrderId"=$1`,[id])).rows[0];
 const hours=Number(order.PlannedLaborHours),start=Date.parse(order.PlannedStartAt);
 if(!validAdministrativeClearance(order,ready)||!Number.isFinite(start)||start>Date.now()||!Number.isFinite(hours)||hours<=0||Date.parse(ready.ExpiresAt)<Date.now()+hours*3600000)
  throw new ApiError(409,"Verified site clearance, approved scope and a current scheduled work window are required before starting.","ADMINISTRATIVE_WORK_NOT_READY");
}
