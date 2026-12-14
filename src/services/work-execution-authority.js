// Authorization to observe/administer a work order is not authorization to
// attest physical work. External providers need not be registered users.
export function executionAuthority(order,user,external=null){
 const externalWork=order?.RouteType==="PROCUREMENT"&&order.ExecutionType!=="INTERNAL";
 const same=(id)=>!!id&&String(id)===String(user?.id??"");
 if(externalWork){
  const allowed=same(external?.CoordinatorUserId);
  return {allowed,actorType:"EXTERNAL_COORDINATOR",reason:allowed?null:"Only the designated university coordinator may record work on behalf of the external provider."};
 }
 const allowed=same(order?.ResponsibleLeadUserId);
 return {allowed,actorType:"INTERNAL_LEAD",reason:allowed?null:"Only the assigned responsible lead may record work execution."};
}
