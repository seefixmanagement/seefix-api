// One-time migration of the previously released numbered automation namespace.
// The old prefix is constructed from its release number; it is never used by the runtime.
const previousRelease = 3;
const oldPrefix = "V" + previousRelease;
const oldTag = oldPrefix.toLowerCase();
const tableNames = Object.freeze({
  "AutomationControl": "AutomationControl",
  "WorkflowJobs": "AutomationWorkflowJobs",
  "WorkerQualifications": "WorkerQualifications",
  "WorkerAvailability": "WorkerAvailability",
  "WorkerLeave": "WorkerLeave",
  "PolicyVersions": "MaintenancePolicyVersions",
  "PolicyApprovals": "PolicyApprovals",
  "CapabilityPolicies": "CapabilityPolicies",
  "ImageChecks": "ImageAuthenticityChecks",
  "DispatchReservations": "DispatchReservations",
  "DispatchReadiness": "DispatchReadiness",
  "ExternalCoordination": "ExternalCoordination",
  "ExternalDispatches": "ExternalDispatches",
  "KnowledgeDocuments": "AutomationKnowledgeDocuments",
  "KnowledgeChunks": "AutomationKnowledgeChunks",
  "HistoricalKnowledge": "AutomationHistoricalKnowledge",
  "JobAdvice": "AutomationJobAdvice",
  "WorkerHeartbeats": "AutomationWorkerHeartbeats",
  "SafetyEscalations": "SafetyEscalations",
  "EvidenceReviews": "ImageEvidenceReviews",
  "HybridPlans": "HybridDispatchPlans",
  "RoutingEvidence": "RoutingEvidence",
  "CompletionPolicies": "CompletionPolicies",
  "CompletionSignoffs": "CompletionSignoffs",
  "ShadowDecisions": "AutomationShadowDecisions"
});
const oldPolicy = "uclm-" + oldTag + "-draft-1";
const newPolicy = "uclm-maintenance-draft-1";
const systemId = "f3000000-0000-4000-8000-000000000001";
const oldEmail = "seefix-" + oldTag + "-system@example.invalid";
const newEmail = "seefix-automation-system@example.invalid";
const oldCheck = "CK_" + oldPrefix + "SystemPrincipalDisabled";
const newCheck = "CK_AutomationSystemPrincipalDisabled";
const oldEvidencePrefix = oldTag + "-visual-evidence-";
const newEvidencePrefix = "maintenance-visual-evidence-";

const quote = value => '"' + String(value).replaceAll('"','""') + '"';
const qualified = name => 'dbo.' + quote(name);
function renameText(value) {
  let s = value.replaceAll(oldPolicy,newPolicy).replaceAll(oldEmail,newEmail)
    .replaceAll(oldEvidencePrefix,newEvidencePrefix);
  for (const [suffix,name] of Object.entries(tableNames)) s=s.replaceAll(oldPrefix+suffix,name);
  return s.replaceAll(oldPrefix,"Automation").replaceAll(oldTag+"-","automation-").replaceAll(oldTag+"_","automation_");
}
const renameName = value => renameText(value).slice(0,63);
const isOld = value => value.includes(oldPrefix)||value.includes(oldTag+"-")||value.includes(oldTag+"_");
const relationRows = async c => (await c.query("SELECT cl.relname AS name,cl.relkind::text AS kind FROM pg_class cl JOIN pg_namespace n ON n.oid=cl.relnamespace WHERE n.nspname='dbo' ORDER BY cl.relname")).rows;
const constraintRows = async c => (await c.query("SELECT con.conname AS name,cl.relname AS parent FROM pg_constraint con JOIN pg_class cl ON cl.oid=con.conrelid JOIN pg_namespace n ON n.oid=cl.relnamespace WHERE n.nspname='dbo' ORDER BY cl.relname,con.conname")).rows;
const triggerRows = async c => (await c.query("SELECT tr.tgname AS name,cl.relname AS parent FROM pg_trigger tr JOIN pg_class cl ON cl.oid=tr.tgrelid JOIN pg_namespace n ON n.oid=cl.relnamespace WHERE n.nspname='dbo' AND NOT tr.tgisinternal ORDER BY cl.relname,tr.tgname")).rows;
const routineRows = async c => (await c.query("SELECT p.oid,p.proname AS name,p.prokind::text AS kind,pg_get_function_identity_arguments(p.oid) AS args,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='dbo' AND p.prokind IN ('f','p') ORDER BY p.proname,p.oid")).rows;

export async function legacyAutomationObjects(c) {
  // A single pg.Client must not run overlapping queries (pg 9 removes that behavior).
  const relations=await relationRows(c);
  const constraints=await constraintRows(c);
  const triggers=await triggerRows(c);
  const routines=await routineRows(c);
  return [
    ...relations.filter(r=>isOld(r.name)).map(r=>"relation:"+r.name),
    ...constraints.filter(r=>isOld(r.name)).map(r=>"constraint:"+r.parent+"."+r.name),
    ...triggers.filter(r=>isOld(r.name)).map(r=>"trigger:"+r.parent+"."+r.name),
    ...routines.filter(r=>isOld(r.name)||isOld(r.definition)).map(r=>"routine:"+r.name+"("+r.args+")")
  ];
}
async function exists(c,table,column) {
  return (await c.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name=$1 AND column_name=$2) AS ok",[table,column])).rows[0].ok;
}
async function hasRelation(c,name) {
  return (await c.query("SELECT to_regclass($1) IS NOT NULL AS ok",[qualified(name)])).rows[0].ok;
}
async function renameRelation(c,row,kind) {
  const next=renameName(row.name);
  if(next===row.name)return;
  if(await hasRelation(c,next))throw Error("Legacy rename destination already exists: "+next);
  await c.query("ALTER "+kind+" "+qualified(row.name)+" RENAME TO "+quote(next));
}
async function updateSystemPrincipal(c) {
  const u=(await c.query('SELECT "IsActive","Email","PasswordHash" FROM dbo."Users" WHERE "Id"=$1 FOR UPDATE',[systemId])).rows[0];
  if(!u)return;
  if(u.IsActive!==false||u.PasswordHash!=="!DISABLED-SYSTEM-PRINCIPAL!"||![oldEmail,newEmail].includes(u.Email))throw Error("Existing automation system principal is not the expected disabled identity.");
  const constraints=await constraintRows(c);
  if(constraints.some(r=>r.parent==="Users"&&r.name===oldCheck))await c.query('ALTER TABLE dbo."Users" DROP CONSTRAINT '+quote(oldCheck));
  if(!constraints.some(r=>r.parent==="Users"&&r.name===newCheck))await c.query(
    'ALTER TABLE dbo."Users" ADD CONSTRAINT '+quote(newCheck)+
    " CHECK (\"Id\"<>'"+systemId+"' OR (\"IsActive\" IS FALSE AND \"Email\"='"+newEmail+"' AND \"PasswordHash\"='!DISABLED-SYSTEM-PRINCIPAL!')) NOT VALID"
  );
  await c.query('UPDATE dbo."Users" SET "Email"=$2,"FullName"=$3 WHERE "Id"=$1 AND "Email"=$4',[systemId,newEmail,"SEEFIX Automation (system)",oldEmail]);
  // Flush any deferred user events before validating a constraint or replaying DDL.
  await c.query("SET CONSTRAINTS ALL IMMEDIATE");
  await c.query('ALTER TABLE dbo."Users" VALIDATE CONSTRAINT '+quote(newCheck));
}
async function rekeyPolicy(c) {
  if(!await hasRelation(c,"MaintenancePolicyVersions"))return;
  const old=(await c.query('SELECT "Status","Rules","CreatedAt" FROM dbo."MaintenancePolicyVersions" WHERE "Version"=$1',[oldPolicy])).rows[0];
  if(!old)return;
  await c.query('INSERT INTO dbo."MaintenancePolicyVersions" ("Version","Status","Rules","CreatedAt") SELECT $2,"Status","Rules","CreatedAt" FROM dbo."MaintenancePolicyVersions" WHERE "Version"=$1 ON CONFLICT ("Version") DO NOTHING',[oldPolicy,newPolicy]);
  const same=(await c.query('SELECT a."Status"=b."Status" AND a."Rules"=b."Rules" AS same FROM dbo."MaintenancePolicyVersions" a JOIN dbo."MaintenancePolicyVersions" b ON b."Version"=$2 WHERE a."Version"=$1',[oldPolicy,newPolicy])).rows[0]?.same;
  if(same!==true)throw Error("Policy identifier collision: old and new rules differ.");
  for(const [table,column] of [["AutomationShadowDecisions","PolicyVersion"],["PolicyApprovals","Version"],["AutomationJobAdvice","PolicyVersion"]]){
    if(await exists(c,table,column))await c.query("UPDATE "+qualified(table)+" SET "+quote(column)+"=$2 WHERE "+quote(column)+"=$1",[oldPolicy,newPolicy]);
  }
  await c.query('DELETE FROM dbo."MaintenancePolicyVersions" WHERE "Version"=$1',[oldPolicy]);
}
async function rekeyPrefix(c,table,column,from,to) {
  if(!await exists(c,table,column))return;
  const q=quote(column);
  await c.query("UPDATE "+qualified(table)+" SET "+q+"=$2||substring("+q+" from length($1)+1) WHERE left("+q+",length($1))=$1",[from,to]);
}
async function rekeyJson(c,table,column,jsonPath,from,to,exact=false) {
  if(!await exists(c,table,column))return;
  const q=quote(column),oldValue=q+"#>>$1::text[]";
  const predicate=exact?oldValue+"=$2":"left("+oldValue+",length($2))=$2";
  const replacement=exact?"$3::text":"$3::text||substring("+oldValue+" from length($2)+1)";
  await c.query("UPDATE "+qualified(table)+" SET "+q+"=jsonb_set("+q+",$1::text[],to_jsonb("+replacement+"),false) WHERE "+predicate,[jsonPath,from,to]);
}
export async function renameLegacyAutomation(c) {
  const before=await legacyAutomationObjects(c);
  if(!before.length)return {renamed:0};
  // This function is called inside the updater's single transaction and advisory lock.
  // Rename objects in place so foreign keys, primary keys, row IDs and grants survive.
  // No DROP TABLE, CASCADE, trigger disabling, or data reset.
  const kinds={r:"TABLE",p:"TABLE",v:"VIEW",m:"MATERIALIZED VIEW",S:"SEQUENCE"};
  for(const r of await relationRows(c))if(isOld(r.name)&&kinds[r.kind])await renameRelation(c,r,kinds[r.kind]);
  for(const r of await routineRows(c))if(isOld(r.name)){
    await c.query("ALTER "+(r.kind==="p"?"PROCEDURE":"FUNCTION")+" "+qualified(r.name)+"("+r.args+") RENAME TO "+quote(renameName(r.name)));
  }
  // Function names are dependency-tracked, but text function bodies are not.
  for(const r of await routineRows(c)){
    const definition=renameText(r.definition);
    if(definition!==r.definition)await c.query(definition);
  }
  await updateSystemPrincipal(c);
  for(const r of await constraintRows(c))if(isOld(r.name)){
    await c.query("ALTER TABLE "+qualified(r.parent)+" RENAME CONSTRAINT "+quote(r.name)+" TO "+quote(renameName(r.name)));
  }
  // Renaming a constraint can also rename its backing index; inspect again.
  for(const r of await relationRows(c))if(isOld(r.name)&&["i","I"].includes(r.kind))await renameRelation(c,r,"INDEX");
  for(const r of await triggerRows(c))if(isOld(r.name)){
    await c.query("ALTER TRIGGER "+quote(r.name)+" ON "+qualified(r.parent)+" RENAME TO "+quote(renameName(r.name)));
  }
  await rekeyPolicy(c);
  await rekeyPrefix(c,"AutomationWorkflowJobs","LeaseOwner",oldTag+"-","automation-");
  await rekeyPrefix(c,"AutomationWorkerHeartbeats","WorkerId",oldTag+"-","automation-");
  if(await exists(c,"WorkOrderPeople","Notes"))await c.query('UPDATE dbo."WorkOrderPeople" SET "Notes"=$2 WHERE "Notes"=$1',["Assigned by SEEFIX "+oldPrefix+" automation","Assigned by SEEFIX automation"]);
  for(const version of ["1","2"])await rekeyJson(c,"WorkOrders","CompletionAssessmentJson",["evidence_contract","version"],oldEvidencePrefix+version,newEvidencePrefix+version,true);
  await rekeyPrefix(c,"Notifications","Type",oldPrefix+"_","AUTOMATION_");
  await rekeyJson(c,"Notifications","Payload",["deduplicationKey"],oldTag+"-","automation-");
  await rekeyJson(c,"OutboxEvents","Payload",["type"],oldPrefix+"_","AUTOMATION_");
  await rekeyPrefix(c,"OutboxEvents","DeduplicationKey",oldTag+"-","automation-");
  // Do not rewrite immutable audit history or user-authored text.
  if(await hasRelation(c,"AutomationControl"))await c.query('UPDATE dbo."AutomationControl" SET "Mode"=\'SHADOW\',"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"HybridDispatchEnabled"=false,"RoutingEnabled"=false,"CompletionEnabled"=false,"ApprovalReference"=NULL,"ApprovedBy"=NULL,"ExpiresAt"=NULL,"Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() WHERE "Mode"<>\'SHADOW\' OR "InternalDispatchEnabled" OR "ExternalDispatchEnabled" OR "HybridDispatchEnabled" OR "RoutingEnabled" OR "CompletionEnabled"');
  await c.query("SET CONSTRAINTS ALL IMMEDIATE");
  const remaining=await legacyAutomationObjects(c);
  if(remaining.length)throw Error("Unmapped legacy automation objects: "+remaining.join(", "));
  return {renamed:before.length};
}
