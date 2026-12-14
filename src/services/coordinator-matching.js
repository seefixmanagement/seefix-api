import { isTestReport,testReportIdentity,isTestAccount } from "./automation-test-scope.js";

export const COORDINATOR_POLICY_VERSION="coordination-skills-v1";
export const REQUIRED_COORDINATION_SKILLS=["COORD_EXTERNAL_MAINTENANCE","COORD_WORK_ORDER_MANAGEMENT"];
const additional=["COORD_CONTRACTOR_MANAGEMENT","COORD_COMPLETION_DOCUMENTATION","COORD_MAINTENANCE_SAFETY"];
const roles=["MAINTENANCE_STAFF","WORKER","MAINTENANCE_SUPERVISOR"];
const time=v=>v==null?NaN:new Date(v).getTime();
const proficiency=q=>Number.isInteger(Number(q.Proficiency))&&Number(q.Proficiency)>=2&&Number(q.Proficiency)<=5;
const demoOnly=/(demo[\s_-]*only|regression[\s_-]*test|simulated[\s_-]*demo)/i;
const wait=reason=>({action:"WAIT_DEPENDENCY",reason,executionAllowed:false});

export function rankCoordinators(users,{now=new Date(),demo=false,excludedIds=[],preferredId=null,manual=false}={}){
 const at=time(now);
 if(!Number.isFinite(at))return [];
 return users.flatMap(u=>{
  if(u.IsActive!==true||!roles.includes(u.Role)||isTestAccount(u.Email)!==demo||excludedIds.includes(u.Id)||u.Busy!==false||preferredId&&u.Id!==preferredId)return [];
  const skills=(u.skills??[]).filter(q=>q.RevokedAt==null&&time(q.ExpiresAt)>at&&proficiency(q)&&typeof q.EvidenceReference==="string"&&q.EvidenceReference.trim()&&(demo||!demoOnly.test(q.EvidenceReference)));
  if(!manual&&!REQUIRED_COORDINATION_SKILLS.every(code=>skills.some(q=>q.Code===code)))return [];
  if(!manual&&!(u.availability??[]).some(a=>a.RevokedAt==null&&time(a.AvailableFrom)<=at&&time(a.AvailableUntil)>at))return [];
  if((u.leave??[]).some(l=>l.RevokedAt==null&&time(l.LeaveFrom)<=at&&time(l.LeaveUntil)>at))return [];
  const score=skills.filter(q=>additional.includes(q.Code)).reduce((n,q)=>n+Number(q.Proficiency),0);
  const count=Number(u.ActiveCount);
  if(!Number.isSafeInteger(count)||count<0)return [];
  return [{id:u.Id,name:u.FullName,role:u.Role,activeCoordinationCount:count,optionalSkillScore:score,skills:skills.map(q=>({code:q.Code,proficiency:Number(q.Proficiency),expiresAt:q.ExpiresAt})).sort((a,b)=>a.code.localeCompare(b.code))}];
 }).sort((a,b)=>a.activeCoordinationCount-b.activeCoordinationCount||b.optionalSkillScore-a.optionalSkillScore||roles.indexOf(a.role)-roles.indexOf(b.role)||String(a.id).localeCompare(String(b.id)));
}

// The database is the sole source of worker qualifications, current shifts and leave.
export async function coordinatorCandidates(c,order,{now=new Date(),preferredId=null,excludedIds=[],manual=false}={}){
 const identity=await testReportIdentity(c,order.ReportId);
 if(!identity)return [];
 const demo=isTestReport(identity);
 const rows=(await c.query(`SELECT u."Id",u."FullName",u."Role",u."Email",u."IsActive",
 EXISTS(SELECT 1 FROM dbo."WorkOrders" w WHERE w."Id"<>$1 AND w."Status" NOT IN ('COMPLETED','CANCELLED')
 AND (w."ResponsibleLeadUserId"=u."Id" OR EXISTS(SELECT 1 FROM dbo."WorkOrderPeople" p WHERE p."WorkOrderId"=w."Id" AND p."UserId"=u."Id"))) AS "Busy",
 (SELECT count(*)::int FROM dbo."ExternalDispatches" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."AssignedAt"=d."AssignedAt" AND w."ProcurementOutcomeId"=d."ProcurementOutcomeId" WHERE d."CoordinatorUserId"=u."Id" AND w."Id"<>$1 AND w."Status" NOT IN ('COMPLETED','CANCELLED')) AS "ActiveCount",
 COALESCE((SELECT jsonb_agg(jsonb_build_object('Code',s."Code",'Proficiency',q."Proficiency",'ExpiresAt',q."ExpiresAt",'RevokedAt',q."RevokedAt",'EvidenceReference',q."EvidenceReference")) FROM dbo."WorkerQualifications" q JOIN dbo."Skills" s ON s."Id"=q."SkillId" AND s."IsActive" JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE q."UserId"=u."Id" AND s."Code"=ANY($2::text[])),'[]'::jsonb) AS skills,
 COALESCE((SELECT jsonb_agg(to_jsonb(a)) FROM dbo."WorkerAvailability" a JOIN dbo."Users" v ON v."Id"=a."RecordedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE a."UserId"=u."Id" AND a."RevokedAt" IS NULL AND a."AvailableUntil">$3),'[]'::jsonb) AS availability,
 COALESCE((SELECT jsonb_agg(to_jsonb(l)) FROM dbo."WorkerLeave" l WHERE l."UserId"=u."Id" AND l."RevokedAt" IS NULL AND l."LeaveUntil">$3),'[]'::jsonb) AS leave
 FROM dbo."Users" u WHERE u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF')`,[order.Id,[...REQUIRED_COORDINATION_SKILLS,...additional],now])).rows;
 return rankCoordinators(rows,{now,demo,preferredId,manual,excludedIds:[...excludedIds,order.ResponsibleLeadUserId].filter(Boolean)});
}

export async function qualifiedCoordinatorRecommendation(c,order,preview,{now=new Date(),preferredId=preview.coordinatorUserId??null}={}){
 const eligible=await coordinatorCandidates(c,order,{now,preferredId,excludedIds:preview.crewUserIds??[]});
 const selected=eligible[0];
 if(!selected)return wait("Awaiting qualified external coordinator: current verified External Maintenance Coordination and Maintenance Work Order Management (level 2+), available shift, no approved leave or conflicting physical assignment required.");
 return {...preview,coordinatorUserId:selected.id,coordinatorSelection:{policy:COORDINATOR_POLICY_VERSION,requiredSkills:REQUIRED_COORDINATION_SKILLS,minimumProficiency:2,selection:preferredId?"DESIGNATED":"AUTOMATIC",...selected},reason:preview.reason+" Qualified coordination skills, current shift and workload checked."};
}
